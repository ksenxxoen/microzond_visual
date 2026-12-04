import { drawChart, fmt } from './chart.js';
import { ModelView, thumbnail } from './model3d.js';
import { buildReport, reportName } from './report.js';
import { SIGNAL_TEXT, PLAN_TEXT, isBad } from './signals.js';

const $ = (id) => document.getElementById(id);
const api = window.api;
const date = (t) => new Date(t).toLocaleString('ru-RU');
// До этого числа станки показаны кнопками, больше: выпадающий список
const SWITCH_BUTTONS = 5;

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

function stat(label, value) {
  return `<span>${label} <b>${value}</b></span>`;
}

function empty(host, text) {
  host.innerHTML = `<div class="empty">${text}</div>`;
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

function licenseText() {
  const lic = app.license;
  const plan = PLAN_TEXT[lic.plan] || lic.plan;
  const kind = lic.kind === 'trial' ? `Пробная версия, осталось дней: ${lic.daysLeft}` : `Тариф ${plan}`;
  return `${kind}. Клиент: ${lic.customer || 'не указан'}.<br>
    Деталей в партии: ${limit(lic.maxParts)}. Станков: ${limit(lic.maxMachines)}. Компьютеров в лицензии: ${lic.pcs}.`;
}

function renderLicense() {
  const lic = app.license;
  $('license').hidden = lic.valid;
  $('lic-reason').textContent = lic.reason;
  $('lic-code').textContent = lic.code;
}

function renderSwitcher() {
  const host = $('machines');
  const active = machine();
  const dot = (m) => `<span class="status ${m.alarm ? 'bad' : ''}">${m.locked ? '' : '<i></i>'}${m.name}</span>`;
  if (app.machines.length === 1) {
    host.innerHTML = '';
  } else if (app.machines.length <= SWITCH_BUTTONS) {
    host.innerHTML = app.machines
      .map((m) => `<button data-id="${m.id}" class="${m.id === active.id ? 'on' : ''}">${dot(m)}</button>`)
      .join('');
  } else {
    const options = app.machines.map((m) => {
      const mark = m.locked ? ' (вне тарифа)' : m.alarm ? ' (сигнал)' : '';
      return `<option value="${m.id}" ${m.id === active.id ? 'selected' : ''}>${m.name}${mark}</option>`;
    });
    host.innerHTML = `<select>${options.join('')}</select>`;
  }
  for (const b of host.querySelectorAll('button')) b.addEventListener('click', () => setMachine(Number(b.dataset.id)));
  const sel = host.querySelector('select');
  if (sel) sel.addEventListener('change', () => setMachine(Number(sel.value)));
}

function renderHeader() {
  const m = machine();
  $('program').textContent = detail && detail.program ? detail.program : 'нет';
  $('batch').textContent = detail ? detail.id : 'нет';
  $('batch').title = detail ? `Начата ${date(detail.startedAt)}` : '';
  $('count').textContent = records().length;
  $('archive').hidden = !detail || detail.current;
  $('btn-current').hidden = !detail || detail.current;
  $('btn-list').classList.toggle('on', view === 'list');
  $('btn-settings').classList.toggle('on', view === 'settings');
  const lic = app.license;
  $('lic-info').textContent = lic.kind === 'trial' ? `Проба, дней: ${lic.daysLeft}` : '';
  const notice = m.locked ? 'Станок вне тарифа' : m.notice;
  $('notice').hidden = !notice;
  $('notice').textContent = notice || '';
  $('notice').title = notice || '';
  renderSwitcher();
}

function statusOf(signal) {
  if (!signal) return ['', 'Норма'];
  return [isBad(signal) ? 'bad' : 'warn', SIGNAL_TEXT[signal]];
}

function renderTable() {
  const host = $('table');
  const recs = records();
  const m = machine();
  $('nav').hidden = recs.length < 2;
  if (!recs.length) {
    $('table-stats').innerHTML = '';
    let msg = m.errors.result || `Нет измерений. Ожидание файла в папке<br>${m.resultDir}`;
    if (m.locked) msg = 'Станок не входит в тариф. Число станков указано в настройках, раздел Лицензия.';
    empty(host, msg);
    return;
  }
  const { at, rec, prev } = currentPart();
  $('table-stats').innerHTML = stat('Деталь', `${rec.n} из ${recs.length}`) + stat('Измерено', date(rec.t));
  $('nav-prev').disabled = at === 0;
  $('nav-next').disabled = at === recs.length - 1;
  $('nav-last').disabled = at === recs.length - 1;

  let rows = '';
  for (const id of Object.keys(rec.values).sort((a, b) => a - b)) {
    const v = rec.values[id];
    const before = prev && prev.values[id] !== undefined ? prev.values[id] : null;
    const spec = app.config.params[id] || {};
    const c = detail.charts[id];
    const signal = c ? c.signals[c.parts.indexOf(rec.n)] : null;
    const [cls, text] = statusOf(signal);
    const diff = before === null ? '' : (v - before >= 0 ? '+' : '') + fmt(v - before);
    rows += `<tr data-id="${id}" class="${id === selected ? 'selected' : ''}">
      <td class="name">P${id}${spec.name ? `<small>${spec.name}</small>` : ''}</td>
      <td class="cur">${fmt(v)}</td>
      <td class="prev">${fmt(before)}</td>
      <td class="diff">${diff}</td>
      <td><span class="status ${cls}"><i></i>${text}</span></td>
    </tr>`;
  }
  const scroll = host.scrollTop;
  host.innerHTML = `<table>
    <thead><tr>
      <th>Параметр</th>
      <th>Выбранная<small>деталь ${rec.n}</small></th>
      <th>Предыдущая<small>${prev ? `деталь ${prev.n}` : 'нет'}</small></th>
      <th>Разница</th>
      <th>Состояние</th>
    </tr></thead>
    <tbody>${rows}</tbody></table>`;
  host.scrollTop = scroll;
  for (const tr of host.querySelectorAll('tbody tr')) {
    tr.addEventListener('click', () => {
      selected = tr.dataset.id;
      render();
    });
  }
}

function renderChart(series) {
  const host = $('chart');
  const points = series.get(selected);
  const c = detail && detail.charts[selected];
  if (!points || !c) {
    $('chart-title').textContent = 'Карта Шухарта';
    $('chart-stats').innerHTML = '';
    empty(host, 'Нет данных для карты');
    return;
  }
  const spec = app.config.params[selected] || {};
  $('chart-title').textContent = `Карта Шухарта, P${selected}${spec.name ? ' ' + spec.name : ''}`;
  $('chart-stats').innerHTML =
    stat('Деталей', c.n) +
    stat('Среднее', fmt(c.mean)) +
    (c.sigma === null ? '' : stat('Сигма', c.sigma.toFixed(4))) +
    (c.n < 20 ? '<span>Границы предварительные, мало данных</span>' : '');
  drawChart(host, points, c, spec, { picked: currentPart().rec.n, onPick: pick });
}

function renderModel() {
  const host = $('model');
  if (!model) {
    empty(host, '3D недоступно на этом компьютере');
    return;
  }
  const m = detail ? detail.model : null;
  const mach = machine();
  const key = m && m.profile ? JSON.stringify(m.profile) : `${mach.id}|${m && m.name}|${mach.errors.prog}`;
  if (key === modelKey) return;
  modelKey = key;
  for (const n of host.querySelectorAll('.empty, .note')) n.remove();
  const ok = Boolean(m && m.profile);
  host.querySelector('canvas').style.visibility = ok ? 'visible' : 'hidden';
  if (!ok) {
    $('model-stats').innerHTML = '';
    const msg = m ? 'В программе нет рабочих ходов' : mach.errors.prog || 'Нет программы';
    host.insertAdjacentHTML('beforeend', `<div class="empty">${msg}</div>`);
    return;
  }
  $('model-stats').innerHTML =
    `<span>${m.name}</span>` + stat('Длина', m.length.toFixed(1)) + stat('Диаметр', m.maxDia.toFixed(1));
  if (m.warnings.length) {
    host.insertAdjacentHTML('beforeend', `<div class="note">${m.warnings.join('<br>')}</div>`);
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
  const sort = $('list-sort').value;
  return [...list].sort((a, b) => {
    if (sort === 'machine') return text(a.machine, b.machine) || byDate(a, b);
    if (sort === 'part') return text(partName(a), partName(b)) || byDate(a, b);
    return byDate(a, b);
  });
}

function renderList() {
  const cards = sortedList().map((b) => {
    const m = b.model;
    const img = m && m.profile ? thumbnail(`${JSON.stringify(m.profile).length}:${m.length}:${m.maxDia}`, m.profile, m.length) : null;
    const cls = b.alarms ? 'bad' : '';
    return `<div class="card ${b.current ? 'current' : ''}" data-machine="${b.machineId}" data-id="${b.id}">
      <div class="thumb">${img ? `<img src="${img}" alt="">` : 'Нет модели'}</div>
      <div class="info">
        <div class="title">Партия ${b.id}${b.current ? '<span class="tag">Текущая</span>' : ''}</div>
        <div class="row"><span>Станок</span><b>${b.machine}</b></div>
        <div class="row"><span>Деталь</span><b title="${partName(b)}">${partName(b) || 'нет'}</b></div>
        <div class="row"><span>Начата</span><b>${date(b.startedAt)}</b></div>
        <div class="row"><span>Измерено</span><b>${b.lastAt ? date(b.lastAt) : 'нет'}</b></div>
        <div class="row"><span>Деталей</span><b>${b.count}</b></div>
        <div class="row"><span>Деталей с сигналами</span><b><span class="status ${cls}"><i></i>${b.alarms}</span></b></div>
      </div>
    </div>`;
  });
  $('cards').innerHTML = cards.join('') || '<div class="label">Партий пока нет</div>';
  for (const card of $('cards').querySelectorAll('.card')) {
    card.addEventListener('click', () => open(Number(card.dataset.machine), Number(card.dataset.id)));
  }
}

function renderSettings() {
  const lic = app.license;
  $('set-license').innerHTML = licenseText();
  $('set-code').textContent = lic.code;
  $('machine-limit').textContent = `Тариф позволяет станков: ${limit(lic.maxMachines)}`;
  // Поле имени не перерисовываем, пока в нем печатают
  const host = $('machine-rows');
  if (host.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  host.innerHTML = app.machines
    .map(
      (m) => `<div class="machine ${m.locked ? 'locked' : ''}" data-id="${m.id}">
        <input type="text" value="${m.name.replace(/"/g, '&quot;')}" maxlength="40">
        <div class="path"><small>Папка программ</small><b title="${m.progDir}">${m.progDir}</b></div>
        <button data-act="prog">Выбрать</button>
        <div class="path"><small>Папка результатов</small><b title="${m.resultDir}">${m.resultDir}</b></div>
        <button data-act="result">Выбрать</button>
        <button data-act="remove" ${app.machines.length < 2 ? 'disabled' : ''}>Удалить</button>
      </div>`,
    )
    .join('');
  for (const row of host.querySelectorAll('.machine')) {
    const id = Number(row.dataset.id);
    row.querySelector('input').addEventListener('change', (e) => api.renameMachine(id, e.target.value));
    row.querySelector('[data-act="prog"]').addEventListener('click', () => api.pickFolder(id, 'prog'));
    row.querySelector('[data-act="result"]').addEventListener('click', () => api.pickFolder(id, 'result'));
    row.querySelector('[data-act="remove"]').addEventListener('click', () => {
      if (confirm('Удалить станок из списка? Накопленные данные останутся на диске.')) api.removeMachine(id);
    });
  }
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

async function load() {
  if (app.license.valid) {
    const m = machine();
    machineId = m.id;
    detail = await api.getBatch(m.id, viewedId === null ? m.currentId : viewedId);
    if (detail && detail.current) viewedId = null;
    if (view === 'list') list = await api.getBatches();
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
  view = view === page ? 'main' : page;
  load();
}

function update(next) {
  app = next;
  load();
}

// Без 3D карта и таблица должны работать
try {
  model = new ModelView($('model'));
} catch {
  model = null;
}
new ResizeObserver(() => app && app.license.valid && view === 'main' && renderChart(buildSeries(records()))).observe($('chart'));

$('btn-list').addEventListener('click', () => show('list'));
$('btn-settings').addEventListener('click', () => show('settings'));
$('btn-current').addEventListener('click', () => open(machine().id, machine().currentId));
$('list-sort').addEventListener('change', () => renderList());
$('nav-prev').addEventListener('click', () => pick(records()[currentPart().at - 1].n));
$('nav-next').addEventListener('click', () => pick(records()[currentPart().at + 1].n));
$('nav-last').addEventListener('click', () => pick(records()[records().length - 1].n));

$('btn-report').addEventListener('click', async () => {
  if (!records().length) {
    alert('В партии нет измерений, отчет пустой.');
    return;
  }
  try {
    await api.saveReport(buildReport(detail, app.config.params, buildSeries(records())), reportName(detail));
  } catch {
    alert('Не удалось сохранить отчет. Возможно, файл открыт в другой программе.');
  }
});
$('btn-batch').addEventListener('click', () => {
  if (confirm(`Начать новую партию на станке ${machine().name}? Карта и сравнение начнутся с нуля.`)) {
    viewedId = null;
    partN = null;
    api.newBatch(machine().id);
  }
});
$('btn-section').addEventListener('click', (e) => {
  const on = e.target.classList.toggle('on');
  if (model) model.setSection(on);
});
$('btn-view').addEventListener('click', () => model && model.resetView());

$('btn-add').addEventListener('click', async () => {
  if (!(await api.addMachine())) alert('Достигнут предел станков по тарифу. Нужен тариф выше.');
});
for (const id of ['lic-copy', 'set-copy']) $(id).addEventListener('click', () => api.copyCode());
for (const id of ['lic-save', 'set-save']) $(id).addEventListener('click', () => api.saveCode());
for (const id of ['lic-load', 'set-load']) $(id).addEventListener('click', () => api.installLicense());

api.onState(update);
api.getState().then(update);
