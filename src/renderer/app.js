import { drawChart, fmt } from './chart.js';
import { ModelView, thumbnail } from './model3d.js';
import { buildReport, reportName } from './report.js';
import { SIGNAL_TEXT, PLAN_TEXT, isBad } from './signals.js';

const $ = (id) => document.getElementById(id);
const api = window.api;
const date = (t) => new Date(t).toLocaleString('ru-RU');

let app = null;
let detail = null;
let list = [];
let view = 'main';
// Просматриваемая партия и деталь. null: текущая партия и последняя деталь.
let viewedId = null;
let partN = null;
let selected = null;
let modelKey = null;
let licenseOpen = false;
let model = null;

const has = (feature) => app.license.features.includes(feature);

function stat(label, value) {
  return `<span>${label} <b>${value}</b></span>`;
}

function empty(host, text) {
  host.innerHTML = `<div class="empty">${text}</div>`;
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

function renderLicense() {
  const lic = app.license;
  const show = !lic.valid || licenseOpen;
  $('license').hidden = !show;
  if (!show) return;
  $('lic-title').textContent = lic.valid ? 'Лицензия' : 'Требуется лицензия';
  $('lic-reason').textContent = lic.valid ? licenseText() : lic.reason;
  $('lic-code').textContent = lic.code;
  $('lic-close').hidden = !lic.valid;
}

function licenseText() {
  const lic = app.license;
  if (!lic.valid) return '';
  const plan = PLAN_TEXT[lic.plan] || lic.plan;
  if (lic.kind === 'trial') return `Пробная версия, осталось дней: ${lic.daysLeft}`;
  return `Тариф ${plan}${lic.customer ? ', ' + lic.customer : ''}`;
}

function renderHeader() {
  $('program').textContent = detail && detail.program ? detail.program : 'нет';
  $('batch').textContent = detail ? detail.id : 'нет';
  $('batch').title = detail ? `Начата ${date(detail.startedAt)}` : '';
  $('count').textContent = records().length;
  $('archive').hidden = !detail || detail.current;
  $('btn-current').hidden = !detail || detail.current;
  $('btn-list').classList.toggle('on', view === 'list');
  const lic = app.license;
  $('lic-info').textContent = lic.kind === 'trial' ? `Проба, дней: ${lic.daysLeft}` : '';
}

function statusOf(signal) {
  if (!signal) return ['', 'Норма'];
  return [isBad(signal) ? 'bad' : 'warn', SIGNAL_TEXT[signal]];
}

function renderTable() {
  const host = $('table');
  const recs = records();
  $('nav').hidden = !has('history') || recs.length < 2;
  if (!recs.length) {
    $('table-stats').innerHTML = '';
    empty(host, app.errors.result || `Нет измерений. Ожидание файла в папке<br>${app.config.resultDir}`);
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
  drawChart(host, points, c, spec, {
    picked: currentPart().rec.n,
    onPick: has('history') ? pick : null,
  });
}

function renderModel() {
  const host = $('model');
  if (!model) {
    empty(host, '3D недоступно на этом компьютере');
    return;
  }
  const m = detail ? detail.model : null;
  const key = m && m.profile ? JSON.stringify(m.profile) : String(m && m.name) + has('model') + app.errors.prog;
  if (key === modelKey) return;
  modelKey = key;
  for (const n of host.querySelectorAll('.empty, .note')) n.remove();
  const ok = Boolean(m && m.profile);
  host.querySelector('canvas').style.visibility = ok ? 'visible' : 'hidden';
  if (!ok) {
    $('model-stats').innerHTML = '';
    let msg = app.errors.prog || 'Нет программы';
    if (!has('model')) msg = '3D-модель доступна в тарифах Стандарт и Профи';
    else if (m) msg = 'В программе нет рабочих ходов';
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

function renderList() {
  const cards = list.map((b) => {
    const m = b.model;
    const img = m && m.profile ? thumbnail(`${b.id}:${m.profile.length}:${m.length}`, m.profile, m.length) : null;
    const cls = b.alarms ? 'bad' : '';
    return `<div class="card ${b.current ? 'current' : ''}" data-id="${b.id}">
      <div class="thumb">${img ? `<img src="${img}" alt="">` : 'Нет модели'}</div>
      <div class="info">
        <div class="title">Партия ${b.id}${b.current ? '<span class="tag">Текущая</span>' : ''}</div>
        <div class="row"><span>Программа</span><b>${b.program || 'нет'}</b></div>
        <div class="row"><span>Начата</span><b>${date(b.startedAt)}</b></div>
        <div class="row"><span>Последняя деталь</span><b>${b.lastAt ? date(b.lastAt) : 'нет'}</b></div>
        <div class="row"><span>Деталей</span><b>${b.count}</b></div>
        <div class="row"><span>Деталей с сигналами</span><b><span class="status ${cls}"><i></i>${b.alarms}</span></b></div>
      </div>
    </div>`;
  });
  $('cards').innerHTML = cards.join('') || '<div class="label">Партий пока нет</div>';
  for (const card of $('cards').querySelectorAll('.card')) {
    card.addEventListener('click', () => open(Number(card.dataset.id)));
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
  if (view === 'list') {
    renderList();
    return;
  }
  renderTable();
  renderChart(series);
  renderModel();
}

async function load() {
  if (app.license.valid) {
    detail = await api.getBatch(viewedId === null ? app.currentId : viewedId);
    if (detail && detail.current) viewedId = null;
    if (view === 'list') list = await api.getBatches();
  }
  render();
}

function open(id) {
  viewedId = id === app.currentId ? null : id;
  partN = null;
  view = 'main';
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

$('btn-list').addEventListener('click', () => {
  if (!has('history')) {
    alert('История партий доступна в тарифе Профи.');
    return;
  }
  view = view === 'list' ? 'main' : 'list';
  load();
});
$('btn-current').addEventListener('click', () => open(app.currentId));
$('nav-prev').addEventListener('click', () => pick(records()[currentPart().at - 1].n));
$('nav-next').addEventListener('click', () => pick(records()[currentPart().at + 1].n));
$('nav-last').addEventListener('click', () => pick(records()[records().length - 1].n));

$('btn-report').addEventListener('click', async () => {
  if (!has('report')) {
    alert('Отчет доступен в тарифах Стандарт и Профи.');
    return;
  }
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
  if (confirm('Начать новую партию? Карта и сравнение начнутся с нуля.')) {
    viewedId = null;
    partN = null;
    api.newBatch();
  }
});
$('btn-prog').addEventListener('click', () => api.pickFolder('prog'));
$('btn-result').addEventListener('click', () => api.pickFolder('result'));
$('btn-section').addEventListener('click', (e) => {
  const on = e.target.classList.toggle('on');
  if (model) model.setSection(on);
});
$('btn-view').addEventListener('click', () => model && model.resetView());

$('btn-license').addEventListener('click', () => {
  licenseOpen = true;
  render();
});
$('lic-close').addEventListener('click', () => {
  licenseOpen = false;
  render();
});
$('lic-copy').addEventListener('click', () => api.copyCode());
$('lic-save').addEventListener('click', () => api.saveCode());
$('lic-load').addEventListener('click', async () => {
  await api.installLicense();
  licenseOpen = false;
});

api.onState(update);
api.getState().then(update);
