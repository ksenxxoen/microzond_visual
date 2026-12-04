// Отчет по партии: карта Шухарта по каждому параметру и таблица всех деталей.
import { controlChart, SIGNAL_TEXT } from '../core/spc.js';
import { drawChart, fmt } from './chart.js';

const COLUMNS = 10;

const STYLE = `
@page { size: A4 landscape; margin: 10mm; }
body { margin: 0; color: #191919; font: 12px/1.35 "Segoe UI", Arial, sans-serif; }
h1 { margin: 0 0 4px; font-size: 20px; }
h2 { margin: 0 0 4px; font-size: 15px; }
.meta { margin-bottom: 12px; color: #555; }
.meta b, .stats b { color: #191919; }
.block { margin-bottom: 14px; break-inside: avoid; }
.stats { display: flex; flex-wrap: wrap; gap: 4px 18px; color: #555; }
.chart svg { display: block; width: 100%; height: auto; }
.chart text { fill: #555; font-size: 12px; }
.chart text.tag { fill: #191919; }
.chart .grid { stroke: #e6e6e6; }
.chart .axis { stroke: #999; }
.chart .center { stroke: #666; }
.chart .limit { stroke: #dc3c3d; stroke-dasharray: 6 4; }
.chart .spec { stroke: #b07a00; stroke-dasharray: 2 4; }
.chart .data { fill: none; stroke: #257de0; stroke-width: 2; stroke-linejoin: round; }
.chart .dot { fill: #257de0; stroke: #fff; stroke-width: 2; }
.chart .dot.bad { fill: #dc3c3d; }
.chart .cross { display: none; }
table { width: 100%; margin-bottom: 14px; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { padding: 3px 8px; border: 1px solid #ccc; text-align: right; }
th { background: #f0f0f0; font-weight: 600; }
th small { display: block; font-weight: 400; }
th:first-child, td:first-child { text-align: center; }
tr { break-inside: avoid; }
td.bad { background: #f9d5d5; font-weight: 600; }
td.warn { background: #fdeebf; }
.legend { color: #555; }
.legend i { display: inline-block; width: 10px; height: 10px; margin: 0 4px 0 12px; border: 1px solid #ccc; }
`;

const date = (t) => new Date(t).toLocaleString('ru-RU');

export function reportName(state) {
  const b = state.batch;
  const prog = (b.program || 'detal').replace(/\.[^.]*$/, '').replace(/[^\wа-яА-Я-]+/g, '_');
  const day = new Date().toISOString().slice(0, 10);
  return `Отчет_${prog}_партия${b.id}_${day}.pdf`;
}

// Карта рисуется в скрытом блоке, в отчет идет готовый SVG
function chartSvg(points, stat, spec) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-5000px;top:0;width:1040px;height:250px';
  document.body.appendChild(box);
  drawChart(box, points, stat, spec, Infinity);
  const svg = box.innerHTML;
  box.remove();
  return svg;
}

export function buildReport(state, series) {
  const b = state.batch;
  const params = state.config.params;
  const marks = new Map();
  let charts = '';

  for (const [id, points] of series) {
    const spec = params[id] || {};
    const values = points.map((p) => p.v);
    const c = controlChart(values);
    const flags = points.map((p, i) => {
      if (spec.usl !== undefined && p.v > spec.usl) return 'limit';
      if (spec.lsl !== undefined && p.v < spec.lsl) return 'limit';
      return c.signals[i];
    });
    points.forEach((p, i) => flags[i] && marks.set(`${id}|${p.n}`, flags[i]));
    const signals = flags.filter(Boolean).length;
    const items = [
      ['Деталей', c.n],
      ['Среднее', fmt(c.mean)],
      ['Мин', fmt(Math.min(...values))],
      ['Макс', fmt(Math.max(...values))],
    ];
    if (c.sigma !== null) {
      items.push(['Сигма', c.sigma.toFixed(4)], ['ВКГ', fmt(c.ucl)], ['НКГ', fmt(c.lcl)]);
    }
    if (spec.lsl !== undefined) items.push(['Допуск от', fmt(spec.lsl)]);
    if (spec.usl !== undefined) items.push(['Допуск до', fmt(spec.usl)]);
    items.push(['Сигналов', signals]);
    charts += `<div class="block">
      <h2>P${id}${spec.name ? ' ' + spec.name : ''}</h2>
      <div class="stats">${items.map(([k, v]) => `<span>${k} <b>${v}</b></span>`).join('')}</div>
      <div class="chart">${chartSvg(points, c, spec)}</div>
    </div>`;
  }

  // Широкую таблицу режем на части по несколько параметров
  const ids = [...series.keys()];
  let tables = '';
  for (let from = 0; from < ids.length; from += COLUMNS) {
    const part = ids.slice(from, from + COLUMNS);
    const head = part
      .map((id) => `<th>P${id}${params[id] && params[id].name ? `<small>${params[id].name}</small>` : ''}</th>`)
      .join('');
    const rows = b.records
      .map((rec) => {
        const cells = part
          .map((id) => {
            const mark = marks.get(`${id}|${rec.n}`);
            const cls = mark === 'limit' ? 'bad' : mark ? 'warn' : '';
            const title = mark ? SIGNAL_TEXT[mark] : '';
            return `<td class="${cls}" title="${title}">${fmt(rec.values[id])}</td>`;
          })
          .join('');
        return `<tr><td>${rec.n}</td><td>${date(rec.t)}</td>${cells}</tr>`;
      })
      .join('');
    tables += `<table><thead><tr><th>Деталь</th><th>Время</th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>${STYLE}</style></head><body>
    <h1>Отчет по контролю качества</h1>
    <div class="meta">
      Программа <b>${b.program || 'нет'}</b>.
      Партия <b>${b.id}</b>, начата ${date(b.startedAt)}.
      Деталей <b>${b.records.length}</b>.
      Отчет составлен ${date(Date.now())}.
    </div>
    ${charts}
    <div class="block">
      <h2>Параметры всех деталей</h2>
      <div class="legend">Выделение:<i style="background:#f9d5d5"></i>вне границ или допуска<i style="background:#fdeebf"></i>серия или тренд</div>
    </div>
    ${tables}
  </body></html>`;
}
