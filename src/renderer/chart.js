// Карта Шухарта в SVG: точки, средняя линия, контрольные границы.
import { SIGNAL_TEXT, isBad } from './signals.js';

const NS = 'http://www.w3.org/2000/svg';
const MAX_POINTS = 50;
const tooltip = document.getElementById('tooltip');

function el(parent, tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const k in attrs) node.setAttribute(k, attrs[k]);
  if (text !== undefined) node.textContent = text;
  parent.appendChild(node);
  return node;
}

export const fmt = (v) => (v === null || v === undefined ? '' : v.toFixed(3));

// points: [{n, t, v}], stat: расчет карты, spec: {lsl, usl}
// opts.limit: сколько точек показать, 0: все. opts.picked: номер выбранной детали.
// opts.onPick: вызов при щелчке по точке. opts.animate: прорисовать линию заново.
// opts.pop: выделить появление последней точки.
export function drawChart(host, points, stat, spec = {}, opts = {}) {
  const limit = opts.limit === 0 ? points.length : opts.limit || MAX_POINTS;
  host.innerHTML = '';
  const w = host.clientWidth;
  const h = host.clientHeight;
  if (!points.length || w < 50 || h < 50) return;

  // Окно точек: последние, либо вокруг выбранной детали
  let first = Math.max(0, points.length - limit);
  const at = points.findIndex((p) => p.n === opts.picked);
  if (at >= 0 && at < first) first = Math.max(0, at - Math.floor(limit / 2));
  const shown = points.slice(first, first + limit);
  const signals = stat.signals.slice(first, first + limit);
  const m = { l: 64, r: 112, t: 16, b: 30 };

  const lines = [];
  if (stat.ucl !== null) {
    lines.push({ v: stat.ucl, cls: 'limit', name: 'ВКГ' });
    lines.push({ v: stat.lcl, cls: 'limit', name: 'НКГ' });
  }
  lines.push({ v: stat.mean, cls: 'center', name: 'CL' });
  if (spec.usl !== undefined) lines.push({ v: spec.usl, cls: 'spec', name: 'Допуск' });
  if (spec.lsl !== undefined) lines.push({ v: spec.lsl, cls: 'spec', name: 'Допуск' });

  const all = [...shown.map((p) => p.v), ...lines.map((l) => l.v)];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.001 || 0.01;
  lo -= pad;
  hi += pad;

  const nMin = shown[0].n;
  const nMax = Math.max(shown[shown.length - 1].n, nMin + 9);
  const x = (n) => m.l + ((n - nMin) / (nMax - nMin)) * (w - m.l - m.r - 12) + 6;
  const y = (v) => m.t + ((hi - v) / (hi - lo)) * (h - m.t - m.b);

  const svg = el(host, 'svg', { viewBox: `0 0 ${w} ${h}`, class: opts.animate ? 'draw' : '' });
  // Полоса между контрольными границами
  if (stat.ucl !== null) {
    el(svg, 'rect', { class: 'band', x: m.l, y: y(stat.ucl), width: w - m.l - m.r, height: Math.max(0, y(stat.lcl) - y(stat.ucl)) });
  }

  const step = niceStep((hi - lo) / 5);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    el(svg, 'line', { class: 'grid', x1: m.l, x2: w - m.r, y1: y(v), y2: y(v) });
    el(svg, 'text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, fmt(v));
  }
  el(svg, 'line', { class: 'axis', x1: m.l, x2: w - m.r, y1: h - m.b, y2: h - m.b });
  const nStep = Math.max(1, Math.ceil((nMax - nMin + 1) / 12));
  for (let n = nMin; n <= nMax; n += nStep) {
    el(svg, 'text', { x: x(n), y: h - m.b + 18, 'text-anchor': 'middle' }, n);
  }
  el(svg, 'text', { x: w - m.r + 8, y: h - m.b + 18 }, 'номер детали');

  // Подписи линий справа, раздвигаем если слипаются
  lines.sort((a, b) => b.v - a.v);
  let lastY = -100;
  for (const l of lines) {
    el(svg, 'line', { class: l.cls, x1: m.l, x2: w - m.r, y1: y(l.v), y2: y(l.v) });
    const ty = Math.max(y(l.v) + 4, lastY + 14);
    el(svg, 'text', { class: 'tag', x: w - m.r + 8, y: ty }, `${l.name} ${fmt(l.v)}`);
    lastY = ty;
  }

  const cross = el(svg, 'line', { class: 'cross', y1: m.t, y2: h - m.b, visibility: 'hidden' });
  el(svg, 'polyline', { class: 'data', pathLength: 1, points: shown.map((p) => `${x(p.n)},${y(p.v)}`).join(' ') });
  shown.forEach((p, i) => {
    const cx = x(p.n);
    const cy = y(p.v);
    // Сигнальные точки рисуем ромбом, не только цветом
    const fresh = opts.pop && i === shown.length - 1 ? ' pop' : '';
    const g = el(svg, 'g', { class: `mark${fresh}`, style: `transform-origin:${cx}px ${cy}px` });
    if (signals[i]) {
      el(g, 'rect', {
        class: `dot ${isBad(signals[i]) ? 'bad' : 'warn'}`, x: cx - 5, y: cy - 5, width: 10, height: 10,
        transform: `rotate(45 ${cx} ${cy})`,
      });
    } else {
      el(g, 'circle', { class: 'dot', cx, cy, r: 3.5 });
    }
    if (p.n === opts.picked) el(svg, 'rect', { class: 'picked', x: cx - 9, y: cy - 9, width: 18, height: 18 });
  });

  const nearest = (e) => {
    const px = e.clientX - svg.getBoundingClientRect().left;
    let best = 0;
    shown.forEach((p, i) => {
      if (Math.abs(x(p.n) - px) < Math.abs(x(shown[best].n) - px)) best = i;
    });
    return best;
  };
  if (opts.onPick) {
    svg.classList.add('pick');
    svg.addEventListener('click', (e) => opts.onPick(shown[nearest(e)].n));
  }
  let last = -1;
  svg.addEventListener('mousemove', (e) => {
    const best = nearest(e);
    if (best !== last) fill(best);
    last = best;
    const tw = tooltip.offsetWidth;
    const left = e.clientX + 14 + tw > window.innerWidth ? e.clientX - tw - 14 : e.clientX + 14;
    tooltip.style.transform = `translate(${left}px, ${e.clientY + 14}px)`;
  });
  const fill = (best) => {
    const p = shown[best];
    cross.setAttribute('x1', x(p.n));
    cross.setAttribute('x2', x(p.n));
    cross.setAttribute('visibility', 'visible');
    const time = new Date(p.t).toLocaleString('ru-RU');
    const sig = signals[best] ? `<br>${SIGNAL_TEXT[signals[best]]}` : '';
    tooltip.innerHTML = `Деталь ${p.n}<br><b>${fmt(p.v)}</b><br>${time}${sig}`;
    tooltip.hidden = false;
  };
  svg.addEventListener('mouseleave', () => {
    cross.setAttribute('visibility', 'hidden');
    tooltip.hidden = true;
    last = -1;
  });
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f > 5 ? 10 : f > 2 ? 5 : f > 1 ? 2 : 1) * p;
}
