import { drawChart, fmt } from './chart.js';
import { ModelView, thumbnail, hasThumb } from './model3d.js';
import { buildReport, reportName } from './report.js';
import { SIGNAL_TEXT, PLAN_TEXT, isBad } from './signals.js';
import { browse, confirmBox, esc, messageBox, toast } from './ui.js';

const $ = (id) => document.getElementById(id);
const api = window.api;
const date = (t) => new Date(t).toLocaleString('ru-RU');
const time = (t) => new Date(t).toLocaleTimeString('ru-RU');
const day = (t) => new Date(t).toLocaleDateString('ru-RU');
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

let app = null;
let detail = null;
let list = [];
let view = 'main';
let machineId = Number(localStorage.getItem('machine')) || null;
// Просматриваемая партия и деталь. null: текущая партия и последняя деталь.
let viewedId = null;
let partN = null;
let selected = null;
let modelKey = null;
let model = null;
let chartLimit = Number(localStorage.getItem('chartLimit') ?? 50);
let listSort = localStorage.getItem('listSort') || 'date';
// Что уже нарисовано: для анимаций и пропуска лишней работы
let chartKey = '';
let chartSig = '';
let chartCount = 0;
let seenPart = '';
const drawn = new WeakMap();

// Меняет разметку только при отличии, чтобы экран не дергался
function put(host, html) {
  if (drawn.get(host) === html) return false;
  drawn.set(host, html);
  host.innerHTML = html;
  return true;
}

function stat(label, value) {
  return `<span>${label}<b>${value}</b></span>`;
}

const limit = (n) => (n === 0 ? 'без предела' : n);

function machine() {
  return app.machines.find((m) => m.id === machineId) || app.machines[0];
}

// Ряды значений по каждому параметру партии
function buildSeries(records) {
  const series = new Map();
  for (const rec of records) {
    for (const id of Object.keys(rec.values)) {
      if (!series.has(id)) series.set(id, []);
      series.get(id).push({ n: rec.n, t: rec.t, v: rec.values[id] });
    }
  }
  return new Map([...series].sort((a, b) => a[0] - b[0]));
}

function records() {
  return detail ? detail.records : [];
}

// Выбранная деталь и ее место в партии
function currentPart() {
  const recs = records();
  let at = recs.findIndex((r) => r.n === partN);
  if (at < 0) at = recs.length - 1;
  return { at, rec: recs[at], prev: recs[at - 1] };
}

function pick(n) {
  const recs = records();
  partN = recs.length && n === recs[recs.length - 1].n ? null : n;
  render();
}

function colors() {
  return [css('--surface'), css('--metal'), css('--accent')];
}

function applyTheme(name) {
  const root = document.documentElement;
  if (root.dataset.theme === name) return;
  // На время смены схемы цвета переходят плавно
  root.classList.add('theming');
  root.dataset.theme = name;
  localStorage.setItem('theme', name);
  setTimeout(() => root.classList.remove('theming'), 260);
  if (model) model.setTheme(...colors());
}

function renderLicense() {
  const lic = app.license;
  $('license').hidden = lic.valid;
  document.body.classList.toggle('nolic', !lic.valid);
  $('lic-reason').textContent = lic.reason;
  $('lic-code').textContent = lic.code;
}

function renderHeader() {
  const m = machine();
  const lic = app.license;
  const alarms = app.machines.filter((x) => x.alarm).length;
  $('machine-name').textContent = m.name;
  $('machine-alarms').hidden = !alarms;
  $('machine-alarms').textContent = alarms;
  $('machine-alarms').title = `Станков с сигналом: ${alarms}`;
  $('machine').classList.toggle('many', app.machines.length > 1);
  $('program').textContent = (detail && detail.program) || 'нет';
  const name = (detail && detail.model && detail.model.name) || 'нет';
  $('part').textContent = name;
  $('part').title = name;
  $('batch').textContent = detail ? detail.id : 'нет';
  $('batch').title = detail ? `Начата ${date(detail.startedAt)}` : '';
  $('archive').hidden = !detail || detail.current;
  $('btn-current').hidden = !detail || detail.current;
  const n = records().length;
  $('count').textContent = lic.maxParts ? `${n} / ${lic.maxParts}` : n;
  $('meter').hidden = !lic.maxParts;
  $('meter-fill').style.transform = `scaleX(${lic.maxParts ? Math.min(1, n / lic.maxParts) : 0})`;
  $('meter').classList.toggle('full', Boolean(lic.maxParts) && n >= lic.maxParts);
  const notice = m.locked ? 'Станок вне тарифа' : m.notice;
  $('notice').hidden = !notice;
  $('notice').textContent = notice || '';
  $('notice').title = notice || '';
  for (const b of $('rail').querySelectorAll('[data-page]')) b.classList.toggle('on', b.dataset.page === view);

  const err = m.locked ? 'Станок вне тарифа' : m.errors.result || m.errors.prog;
  $('watch').className = err ? 'warn' : '';
  $('watch-text').textContent = err || 'Слежение активно';
  $('foot-dir').textContent = m.resultDir;
  $('foot-dir').title = m.resultDir;
  const recs = records();
  $('foot-last').textContent = recs.length ? date(recs[recs.length - 1].t) : 'нет';
  const plan = PLAN_TEXT[lic.plan] || lic.plan;
  $('foot-lic').innerHTML = lic.kind === 'trial' ? `Пробная версия, осталось дней <b>${lic.daysLeft}</b>` : `Тариф <b>${esc(plan)}</b>`;
  $('foot-ver').textContent = app.config.version;
}

function statusOf(signal) {
  if (!signal) return ['', 'Норма'];
  return [isBad(signal) ? 'bad' : 'warn', SIGNAL_TEXT[signal]];
}

// Положение значения между контрольными границами, в процентах шкалы
function gauge(v, c) {
  if (!c || c.ucl === null || c.ucl === c.lcl) return '';
  const pos = 10 + ((v - c.lcl) / (c.ucl - c.lcl)) * 80;
  return `<div class="gauge"><i class="lim" style="left:10%"></i><i class="lim" style="left:90%"></i><i class="mid"></i>
    <i class="pt" style="left:${Math.max(0, Math.min(100, pos)).toFixed(1)}%"></i></div>`;
}

function renderBand(rec, flags) {
  const bad = flags.filter((f) => f.cls === 'bad');
  const warn = flags.filter((f) => f.cls === 'warn');
  const top = bad.length ? bad : warn;
  const cls = bad.length ? 'bad' : warn.length ? 'warn' : '';
  const title = bad.length ? 'СИГНАЛ' : warn.length ? 'ВНИМАНИЕ' : 'НОРМА';
  let sub = 'Все параметры в контрольных границах';
  if (top.length) sub = `P${top[0].id}: ${top[0].text}` + (top.length > 1 ? `, еще параметров: ${top.length - 1}` : '');
  put(
    $('band'),
    `<div class="state ${cls}"><div><div class="big">${title}</div><div class="sub">${sub}</div></div>
      <div class="when"><span class="cap">Измерено ${day(rec.t)}</span><b class="num">${time(rec.t)}</b></div></div>`,
  );
}

function renderTable() {
  const host = $('table');
  const recs = records();
  const m = machine();
  $('nav').hidden = recs.length < 2;
  if (!recs.length) {
    let msg = m.errors.result || `Нет измерений. Ожидание файла в папке<br>${esc(m.resultDir)}`;
    if (m.locked) msg = 'Станок не входит в тариф. Число станков указано в настройках, раздел Лицензия.';
    put($('band'), '');
    put(host, `<div class="empty">${msg}</div>`);
    return;
  }
  const { at, rec, prev } = currentPart();
  $('nav-pos').textContent = `${at + 1} / ${recs.length}`;
  $('nav-first').disabled = $('nav-prev').disabled = at === 0;
  $('nav-next').disabled = $('nav-last').disabled = at === recs.length - 1;

  let rows = '';
  const flags = [];
  for (const id of Object.keys(rec.values).sort((a, b) => a - b)) {
    const v = rec.values[id];
    const before = prev && prev.values[id] !== undefined ? prev.values[id] : null;
    const spec = app.config.params[id] || {};
    const c = detail.charts[id];
    const signal = c ? c.signals[c.parts.indexOf(rec.n)] : null;
    const [cls, text] = statusOf(signal);
    if (cls) flags.push({ id, cls, text });
    const diff = before === null ? '' : (v - before >= 0 ? '+' : '') + fmt(v - before);
    rows += `<tr data-id="${id}" class="${id === selected ? 'sel' : ''} ${cls}">
      <td class="id">P${id}${spec.name ? `<small>${esc(spec.name)}</small>` : ''}</td>
      <td class="v">${fmt(v)}</td>
      <td class="p">${fmt(before)}</td>
      <td class="d">${diff}</td>
      <td>${gauge(v, c)}</td>
      <td class="st">${text}</td>
    </tr>`;
  }
  renderBand(rec, flags);
  const scroll = host.scrollTop;
  const changed = put(
    host,
    `<table><thead><tr>
      <th>Параметр</th><th>Значение</th><th>Пред.</th><th>Разница</th><th>В границах</th><th>Состояние</th>
    </tr></thead><tbody>${rows}</tbody></table>`,
  );
  if (!changed) return;
  host.scrollTop = scroll;
  // Новое измерение коротко подсвечивает значения
  const key = `${machineId}:${detail.id}:${rec.n}`;
  const fresh = partN === null && seenPart && seenPart !== key && seenPart.startsWith(`${machineId}:${detail.id}:`);
  if (fresh) host.firstElementChild.classList.add('fresh');
  if (partN === null) seenPart = key;
}

function renderChart(series) {
  const host = $('chart');
  const points = series.get(selected);
  const c = detail && detail.charts[selected];
  for (const b of $('chart-limit').children) b.classList.toggle('on', Number(b.dataset.n) === chartLimit);
  if (!points || !c) {
    $('chart-title').textContent = 'Карта Шухарта';
    $('chart-stats').innerHTML = '';
    chartSig = '';
    put(host, '<div class="empty">Нет данных для карты</div>');
    return;
  }
  drawn.delete(host);
  const spec = app.config.params[selected] || {};
  $('chart-title').textContent = `Карта Шухарта · P${selected}${spec.name ? ' ' + spec.name : ''}`;
  put(
    $('chart-stats'),
    stat('Среднее', fmt(c.mean)) +
      (c.sigma === null ? '' : stat('Сигма', c.sigma.toFixed(4))) +
      (c.ucl === null ? '' : stat('ВКГ', fmt(c.ucl)) + stat('НКГ', fmt(c.lcl))) +
      (c.n < 20 ? '<span class="soft">Мало данных</span>' : ''),
  );
  const picked = currentPart().rec.n;
  const key = `${machineId}:${detail.id}:${selected}:${chartLimit}`;
  const sig = `${key}:${points.length}:${picked}:${host.clientWidth}x${host.clientHeight}`;
  if (sig === chartSig) return;
  const animate = key !== chartKey;
  const pop = !animate && points.length > chartCount;
  chartSig = sig;
  chartKey = key;
  chartCount = points.length;
  drawChart(host, points, c, spec, { limit: chartLimit, picked, onPick: pick, animate, pop });
}

function renderModel() {
  const host = $('model');
  if (!model) {
    put(host, '<div class="empty">3D недоступно на этом компьютере</div>');
    return;
  }
  const m = detail ? detail.model : null;
  const mach = machine();
  const key = m && m.profile ? JSON.stringify(m.profile) : `${mach.id}|${m && m.name}|${mach.errors.prog}`;
  if (key === modelKey) return;
  modelKey = key;
  for (const n of host.querySelectorAll('.empty, .note')) n.remove();
  const ok = Boolean(m && m.profile);
  host.querySelector('canvas').classList.toggle('off', !ok);
  if (!ok) {
    $('model-stats').innerHTML = '';
    const msg = m ? 'В программе нет рабочих ходов' : mach.errors.prog || 'Нет программы';
    host.insertAdjacentHTML('beforeend', `<div class="empty">${esc(msg)}</div>`);
    return;
  }
  $('model-stats').innerHTML = stat('Длина', m.length.toFixed(1)) + stat('Диаметр', m.maxDia.toFixed(1));
  if (m.warnings.length) {
    host.insertAdjacentHTML('beforeend', `<div class="note">${m.warnings.map(esc).join('<br>')}</div>`);
  }
  model.setProfile(m.profile, m.length);
}

// Название детали: заголовок программы, иначе имя файла
function partName(b) {
  return (b.model && b.model.name) || b.program || '';
}

function sortedList() {
  const byDate = (a, b) => b.startedAt - a.startedAt;
  const text = (a, b) => a.localeCompare(b, 'ru', { numeric: true });
  return [...list].sort((a, b) => {
    if (listSort === 'machine') return text(a.machine, b.machine) || byDate(a, b);
    if (listSort === 'part') return text(partName(a), partName(b)) || byDate(a, b);
    return byDate(a, b);
  });
}

// Картинки моделей рисуются по одной между кадрами, список не подвисает
const thumbJobs = new Map();
let thumbTimer = 0;

function fillThumbs() {
  thumbTimer = 0;
  const img = $('cards').querySelector('img[data-key]:not([src])');
  if (!img || view !== 'list') return;
  const job = thumbJobs.get(img.dataset.key);
  const url = job ? thumbnail(img.dataset.key, job.profile, job.length, colors()) : null;
  for (const same of $('cards').querySelectorAll(`img[data-key="${CSS.escape(img.dataset.key)}"]`)) {
    if (url) same.src = url;
    else same.replaceWith('Нет модели');
  }
  thumbTimer = setTimeout(fillThumbs, 0);
}

function renderList() {
  const theme = document.documentElement.dataset.theme;
  for (const b of $('list-sort').children) b.classList.toggle('on', b.dataset.sort === listSort);
  $('list-count').textContent = `Всего: ${list.length}`;
  thumbJobs.clear();
  const cards = sortedList().map((b) => {
    const m = b.model;
    let thumb = 'Нет модели';
    if (m && m.profile) {
      const key = `${theme}:${JSON.stringify(m.profile).length}:${m.length}:${m.maxDia}:${m.name}`;
      thumbJobs.set(key, m);
      const ready = hasThumb(key) ? thumbnail(key) : null;
      thumb = `<img data-key="${esc(key)}" ${ready ? `src="${ready}"` : ''} alt="">`;
    }
    return `<button class="card ${b.current ? 'current' : ''} ${b.alarms ? 'bad' : ''}" data-machine="${b.machineId}" data-id="${b.id}">
      <div class="thumb">${thumb}</div>
      <div class="info">
        <div class="title"><b>Партия <span class="num">${b.id}</span></b>${b.current ? '<span class="tag on">Текущая</span>' : ''}</div>
        <div class="part" title="${esc(partName(b))}">${esc(partName(b)) || 'Нет программы'}</div>
        <div class="row"><span>Станок</span><b>${esc(b.machine)}</b></div>
        <div class="row"><span>Начата</span><b class="num">${date(b.startedAt)}</b></div>
        <div class="row"><span>Измерено</span><b class="num">${b.lastAt ? date(b.lastAt) : 'нет'}</b></div>
        <div class="nums">
          <div><span class="cap">Деталей</span><b class="num">${b.count}</b></div>
          <div class="alarms"><span class="cap">С сигналами</span><b class="num">${b.alarms}</b></div>
        </div>
      </div>
    </button>`;
  });
  put($('cards'), cards.join('') || '<div class="empty">Партий пока нет</div>');
  if (!thumbTimer) thumbTimer = setTimeout(fillThumbs, 0);
}

function renderSettings() {
  const lic = app.license;
  const theme = document.documentElement.dataset.theme;
  for (const b of $('theme').children) b.classList.toggle('on', b.dataset.theme === theme);
  const plan = PLAN_TEXT[lic.plan] || lic.plan;
  const cell = (label, value) => `<div><span class="cap">${label}</span><b>${value}</b></div>`;
  put(
    $('set-license'),
    cell('Тариф', lic.kind === 'trial' ? `Пробная версия, осталось дней: ${lic.daysLeft}` : esc(plan)) +
      cell('Клиент', esc(lic.customer || 'не указан')) +
      cell('Деталей в партии', limit(lic.maxParts)) +
      cell('Станков', limit(lic.maxMachines)) +
      cell('Компьютеров в лицензии', lic.pcs),
  );
  $('set-code').textContent = lic.code;
  $('machine-limit').innerHTML = stat('По тарифу', limit(lic.maxMachines));
  // Поле имени не перерисовываем, пока в нем печатают
  const host = $('machine-rows');
  if (host.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  put(
    host,
    app.machines
      .map(
        (m, i) => `<div class="machine-row ${m.locked ? 'locked' : ''}" data-id="${m.id}">
        <span class="no num">${i + 1}</span>
        <input type="text" class="input" value="${esc(m.name)}" maxlength="40" spellcheck="false">
        <div class="path"><span class="cap">Папка программ</span><b title="${esc(m.progDir)}"><bdi>${esc(m.progDir)}</bdi></b></div>
        <button class="btn small" data-act="prog">Изменить</button>
        <div class="path"><span class="cap">Папка результатов</span><b title="${esc(m.resultDir)}"><bdi>${esc(m.resultDir)}</bdi></b></div>
        <button class="btn small" data-act="result">Изменить</button>
        <button class="btn small quiet" data-act="remove" ${app.machines.length < 2 ? 'disabled' : ''}>Удалить</button>
        ${m.locked ? '<span class="tag">Вне тарифа</span>' : ''}
      </div>`,
      )
      .join(''),
  );
}

function render() {
  renderLicense();
  if (!app.license.valid) return;
  const series = buildSeries(records());
  if (!series.has(selected)) selected = series.size ? series.keys().next().value : null;
  renderHeader();
  $('page-main').hidden = view !== 'main';
  $('page-list').hidden = view !== 'list';
  $('page-settings').hidden = view !== 'settings';
  if (view === 'list') renderList();
  if (view === 'settings') renderSettings();
  if (view !== 'main') return;
  renderTable();
  renderChart(series);
  renderModel();
}

// Ответы приходят не по порядку: рисуем только самый свежий
let loadNo = 0;

async function load() {
  const no = ++loadNo;
  if (app.license.valid) {
    const m = machine();
    machineId = m.id;
    const next = await api.getBatch(m.id, viewedId === null ? m.currentId : viewedId);
    const all = view === 'list' ? await api.getBatches() : list;
    if (no !== loadNo) return;
    detail = next;
    list = all;
    if (detail && detail.current) viewedId = null;
  }
  render();
}

function setMachine(id) {
  machineId = id;
  localStorage.setItem('machine', id);
  viewedId = null;
  partN = null;
  selected = null;
  load();
}

function open(id, batchId) {
  machineId = id;
  localStorage.setItem('machine', id);
  selected = null;
  viewedId = batchId === machine().currentId ? null : batchId;
  partN = null;
  view = 'main';
  load();
}

function show(page) {
  if (view === page) return;
  view = page;
  load();
}

function update(next) {
  app = next;
  applyTheme(app.config.theme);
  load();
}

// Выбор станка: список с поиском, станки с сигналом сверху
function pickerRows() {
  const find = $('picker-find').value.trim().toLowerCase();
  const rank = (m) => (m.locked ? 2 : m.alarm ? 0 : 1);
  const rows = app.machines
    .filter((m) => m.name.toLowerCase().includes(find))
    .sort((a, b) => rank(a) - rank(b))
    .map((m) => {
      const mark = m.locked ? '<span class="tag">Вне тарифа</span>' : m.alarm ? '<span class="chip">Сигнал</span>' : '';
      return `<button class="pick ${m.id === machine().id ? 'on' : ''}" data-id="${m.id}">
        <b>${esc(m.name)}</b>${mark}<span class="num">${m.locked ? '' : m.count}</span></button>`;
    });
  put($('picker-list'), rows.join('') || '<div class="empty">Станок не найден</div>');
}

function togglePicker(on) {
  if (on && app.machines.length < 2) return;
  $('picker').hidden = !on;
  $('machine').classList.toggle('open', on);
  if (!on) return;
  $('picker-find').value = '';
  pickerRows();
  $('picker-find').focus();
}

async function saveReport() {
  if (!detail || !records().length) {
    messageBox({ title: 'Отчет', text: 'В партии нет измерений, отчет пустой.' });
    return;
  }
  const file = await browse({
    mode: 'save',
    title: 'Сохранить отчет',
    start: localStorage.getItem('reportDir') || app.config.baseDir,
    exts: ['pdf'],
    name: reportName(detail),
  });
  if (!file) return;
  localStorage.setItem('reportDir', file.replace(/[\\/][^\\/]*$/, ''));
  $('btn-report').classList.add('busy');
  try {
    const saved = await api.saveReport(buildReport(detail, app.config.params, buildSeries(records())), file);
    if (saved) toast('Отчет сохранен');
  } catch {
    messageBox({ title: 'Отчет', text: 'Не удалось сохранить отчет. Возможно, файл открыт в другой программе или нет доступа к папке.' });
  }
  $('btn-report').classList.remove('busy');
}

async function saveCode() {
  const file = await browse({ mode: 'save', title: 'Сохранить код компьютера', exts: ['txt'], name: 'Код компьютера.txt' });
  if (!file) return;
  try {
    await api.saveCode(file);
    toast('Код сохранен');
  } catch {
    messageBox({ title: 'Код компьютера', text: 'Не удалось сохранить файл. Проверьте доступ к папке.' });
  }
}

async function loadLicense() {
  const file = await browse({ mode: 'open', title: 'Файл лицензии', exts: ['lic'] });
  if (!file) return;
  try {
    const res = await api.installLicense(file);
    if (res && res.valid) toast('Лицензия установлена');
    else messageBox({ title: 'Лицензия', text: (res && res.reason) || 'Файл лицензии не подходит.' });
  } catch {
    messageBox({ title: 'Лицензия', text: 'Не удалось прочитать файл лицензии.' });
  }
}

async function changeFolder(id, kind) {
  const m = app.machines.find((x) => x.id === id);
  const dir = await browse({
    mode: 'folder',
    title: `${kind === 'prog' ? 'Папка программ' : 'Папка результатов'} · ${m.name}`,
    start: kind === 'prog' ? m.progDir : m.resultDir,
  });
  if (!dir) return;
  if (await api.setFolder(id, kind, dir)) toast('Папка изменена');
  else messageBox({ title: 'Папка', text: 'Папка недоступна. Выберите другую.' });
}

// Без 3D карта и таблица должны работать
try {
  model = new ModelView($('model'));
  model.setTheme(...colors());
} catch {
  model = null;
}
new ResizeObserver(() => app && app.license.valid && view === 'main' && renderChart(buildSeries(records()))).observe($('chart'));

$('rail').addEventListener('click', (e) => {
  const b = e.target.closest('[data-page]');
  if (b) show(b.dataset.page);
});
$('btn-report').addEventListener('click', saveReport);
$('btn-current').addEventListener('click', () => open(machine().id, machine().currentId));
$('nav-first').addEventListener('click', () => pick(records()[0].n));
$('nav-prev').addEventListener('click', () => pick(records()[currentPart().at - 1].n));
$('nav-next').addEventListener('click', () => pick(records()[currentPart().at + 1].n));
$('nav-last').addEventListener('click', () => pick(records()[records().length - 1].n));

$('table').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  selected = tr.dataset.id;
  render();
});
$('chart-limit').addEventListener('click', (e) => {
  if (!e.target.dataset.n) return;
  chartLimit = Number(e.target.dataset.n);
  localStorage.setItem('chartLimit', chartLimit);
  render();
});
$('model-mode').addEventListener('click', (e) => {
  if (e.target.dataset.cut === undefined) return;
  for (const b of $('model-mode').children) b.classList.toggle('on', b === e.target);
  if (model) model.setSection(Boolean(e.target.dataset.cut));
});
$('btn-view').addEventListener('click', () => model && model.resetView());

$('btn-batch').addEventListener('click', async () => {
  const m = machine();
  const yes = await confirmBox({
    title: 'Новая партия',
    text: `Начать новую партию на станке ${m.name}? Карта и сравнение начнутся с нуля, текущая партия уйдет в список партий.`,
    ok: 'Начать',
  });
  if (!yes) return;
  viewedId = null;
  partN = null;
  await api.newBatch(m.id);
  toast('Начата новая партия');
});

$('cards').addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  if (card) open(Number(card.dataset.machine), Number(card.dataset.id));
});
$('list-sort').addEventListener('click', (e) => {
  if (!e.target.dataset.sort) return;
  listSort = e.target.dataset.sort;
  localStorage.setItem('listSort', listSort);
  renderList();
});

$('theme').addEventListener('click', (e) => {
  const name = e.target.dataset.theme;
  if (!name) return;
  applyTheme(name);
  renderSettings();
  api.setTheme(name);
});
$('machine-rows').addEventListener('change', (e) => {
  const row = e.target.closest('.machine-row');
  if (row && e.target.tagName === 'INPUT') api.renameMachine(Number(row.dataset.id), e.target.value);
});
$('machine-rows').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur();
});
$('machine-rows').addEventListener('click', async (e) => {
  const act = e.target.dataset.act;
  const row = e.target.closest('.machine-row');
  if (!act || !row) return;
  const id = Number(row.dataset.id);
  if (act !== 'remove') return changeFolder(id, act);
  const m = app.machines.find((x) => x.id === id);
  const yes = await confirmBox({
    title: 'Удалить станок',
    text: `Удалить станок ${m.name} из списка? Накопленные данные останутся на диске.`,
    ok: 'Удалить',
    danger: true,
  });
  if (yes) api.removeMachine(id);
});
$('btn-add').addEventListener('click', async () => {
  if (await api.addMachine()) toast('Станок добавлен');
  else messageBox({ title: 'Предел тарифа', text: 'Достигнут предел станков по тарифу. Для подключения новых станков нужен тариф выше.' });
});
for (const id of ['lic-copy', 'set-copy']) {
  $(id).addEventListener('click', async () => {
    await api.copyCode();
    toast('Код скопирован');
  });
}
for (const id of ['lic-save', 'set-save']) $(id).addEventListener('click', saveCode);
for (const id of ['lic-load', 'set-load']) $(id).addEventListener('click', loadLicense);

$('machine').addEventListener('click', () => togglePicker($('picker').hidden));
$('picker-find').addEventListener('input', pickerRows);
$('picker-list').addEventListener('click', (e) => {
  const b = e.target.closest('.pick');
  if (!b) return;
  togglePicker(false);
  setMachine(Number(b.dataset.id));
});
$('picker').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') togglePicker(false);
  const rows = [...$('picker-list').querySelectorAll('.pick')];
  if (e.key === 'Enter' && e.target === $('picker-find') && rows.length) rows[0].click();
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const at = rows.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
  (rows[at] || $('picker-find')).focus();
});
document.addEventListener('pointerdown', (e) => {
  if (!$('picker').hidden && !$('picker').contains(e.target) && !$('machine').contains(e.target)) togglePicker(false);
});

function clock() {
  const now = Date.now();
  $('clock-date').textContent = day(now);
  $('clock-time').textContent = time(now);
}
clock();
setInterval(clock, 1000);

api.onState(update);
api.getState().then(update);
