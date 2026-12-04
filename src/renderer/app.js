import { parseProgram } from '../core/gcode.js';
import { simulate } from '../core/sim.js';
import { controlChart, SIGNAL_TEXT } from '../core/spc.js';
import { drawChart, fmt } from './chart.js';
import { ModelView } from './model3d.js';
import { buildReport, reportName } from './report.js';

const $ = (id) => document.getElementById(id);
const api = window.api;

let state = null;
let selected = null;
let programText = null;
let model = null;

function stat(label, value) {
  return `<span>${label} <b>${value}</b></span>`;
}

function empty(host, text) {
  host.innerHTML = `<div class="empty">${text}</div>`;
}

// Ряды значений по каждому параметру текущей партии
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

function statusOf(point, signal, spec) {
  if (spec.usl !== undefined && point.v > spec.usl) return ['bad', 'Выше допуска'];
  if (spec.lsl !== undefined && point.v < spec.lsl) return ['bad', 'Ниже допуска'];
  if (signal === 'limit') return ['bad', SIGNAL_TEXT.limit];
  if (signal) return ['warn', SIGNAL_TEXT[signal]];
  return ['', 'Норма'];
}

function renderHeader() {
  const b = state.batch;
  $('program').textContent = state.program ? state.program.name : 'нет';
  $('batch').textContent = b ? `${b.id} от ${new Date(b.startedAt).toLocaleString('ru-RU')}` : 'нет';
  $('count').textContent = b ? b.records.length : 0;
}

function renderTable(series, records) {
  const host = $('table');
  if (!records.length) {
    $('table-stats').innerHTML = '';
    empty(host, state.errors.result || `Нет измерений. Ожидание файла в папке<br>${state.config.resultDir}`);
    return;
  }
  const cur = records[records.length - 1];
  const prev = records[records.length - 2];
  $('table-stats').innerHTML = stat('Измерено', new Date(cur.t).toLocaleTimeString('ru-RU'));

  let rows = '';
  for (const [id, points] of series) {
    const last = points[points.length - 1];
    if (last.n !== cur.n) continue;
    const before = prev && prev.values[id] !== undefined ? prev.values[id] : null;
    const spec = state.config.params[id] || {};
    const chart = controlChart(points.map((p) => p.v));
    const [cls, text] = statusOf(last, chart.signals[points.length - 1], spec);
    const diff = before === null ? '' : (last.v - before >= 0 ? '+' : '') + fmt(last.v - before);
    rows += `<tr data-id="${id}" class="${id === selected ? 'selected' : ''}">
      <td class="name">P${id}${spec.name ? `<small>${spec.name}</small>` : ''}</td>
      <td class="cur">${fmt(last.v)}</td>
      <td class="prev">${fmt(before)}</td>
      <td class="diff">${diff}</td>
      <td><span class="status ${cls}"><i></i>${text}</span></td>
    </tr>`;
  }
  const scroll = host.scrollTop;
  host.innerHTML = `<table>
    <thead><tr>
      <th>Параметр</th>
      <th>Текущая<small>деталь ${cur.n}</small></th>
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
  if (!points) {
    $('chart-title').textContent = 'Карта Шухарта';
    $('chart-stats').innerHTML = '';
    empty(host, 'Нет данных для карты');
    return;
  }
  const spec = state.config.params[selected] || {};
  const c = controlChart(points.map((p) => p.v));
  $('chart-title').textContent = `Карта Шухарта, P${selected}${spec.name ? ' ' + spec.name : ''}`;
  $('chart-stats').innerHTML =
    stat('Деталей', c.n) +
    stat('Среднее', fmt(c.mean)) +
    (c.sigma === null ? '' : stat('Сигма', c.sigma.toFixed(4))) +
    (c.n < 20 ? '<span>Границы предварительные, мало данных</span>' : '');
  drawChart(host, points, c, spec);
}

function renderModel() {
  const text = state.program ? state.program.text : null;
  if (text === programText) return;
  programText = text;
  const host = $('model');
  if (!model) {
    empty(host, '3D недоступно на этом компьютере');
    return;
  }
  const program = text ? parseProgram(text) : null;
  const result = program ? simulate(program) : null;
  for (const n of host.querySelectorAll('.empty, .note')) n.remove();
  host.querySelector('canvas').style.visibility = result ? 'visible' : 'hidden';
  if (!result) {
    $('model-stats').innerHTML = '';
    const msg = text ? 'В программе нет рабочих ходов' : state.errors.prog || 'Нет программы';
    host.insertAdjacentHTML('beforeend', `<div class="empty">${msg}</div>`);
    return;
  }
  $('model-stats').innerHTML =
    `<span>${program.name}</span>` + stat('Длина', result.length.toFixed(1)) + stat('Диаметр', result.maxDia.toFixed(1));
  if (result.warnings.length) {
    host.insertAdjacentHTML('beforeend', `<div class="note">${result.warnings.join('<br>')}</div>`);
  }
  model.setProfile(result.profile, result.length);
}

function render() {
  const records = state.batch ? state.batch.records : [];
  const series = buildSeries(records);
  if (!series.has(selected)) selected = series.size ? series.keys().next().value : null;
  renderHeader();
  renderTable(series, records);
  renderChart(series);
  renderModel();
}

function update(next) {
  state = next;
  render();
}

// Без 3D карта и таблица должны работать
try {
  model = new ModelView($('model'));
} catch {
  model = null;
}
new ResizeObserver(() => state && renderChart(buildSeries(state.batch ? state.batch.records : []))).observe($('chart'));

$('btn-report').addEventListener('click', async () => {
  const records = state && state.batch ? state.batch.records : [];
  if (!records.length) {
    alert('В партии нет измерений, отчет пустой.');
    return;
  }
  try {
    await api.saveReport(buildReport(state, buildSeries(records)), reportName(state));
  } catch {
    alert('Не удалось сохранить отчет. Возможно, файл открыт в другой программе.');
  }
});
$('btn-batch').addEventListener('click', () => {
  if (confirm('Начать новую партию? Карта и сравнение начнутся с нуля.')) api.newBatch();
});
$('btn-prog').addEventListener('click', () => api.pickFolder('prog'));
$('btn-result').addEventListener('click', () => api.pickFolder('result'));
$('btn-section').addEventListener('click', (e) => {
  const on = e.target.classList.toggle('on');
  if (model) model.setSection(on);
});
$('btn-view').addEventListener('click', () => model && model.resetView());

api.onState(update);
api.getState().then(update);
