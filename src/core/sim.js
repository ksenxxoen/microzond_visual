// Симуляция съема материала на токарном станке.
// Деталь хранится как два массива по оси Z: наружный и внутренний радиус.
import { arcPoints } from './gcode.js';

const INNER_WORDS = /RASTOCH|РАСТОЧ|BORING|ВНУТР/i;
const DRILL_WORDS = /SVERL|СВЕРЛ|DRILL/i;
const GROOVE_WORDS = /OTREZ|ОТРЕЗ|KANAV|КАНАВ|GROOV|CUT/i;
const DRILL_CONE = Math.tan((59 * Math.PI) / 180);

export function simulate(program, opts = {}) {
  const dz = opts.dz || 0.02;
  const warnings = [];
  const cuts = program.sections.flatMap((s) => s.moves.filter((m) => m.kind !== 'rapid'));
  if (!cuts.length) return null;

  let zMin = 0;
  let stockR = 0;
  for (const m of cuts) {
    zMin = Math.min(zMin, m.z1, m.z2);
    stockR = Math.max(stockR, m.r1, m.r2);
  }
  const n = Math.ceil((-zMin + 6) / dz) + 1;
  const rout = new Float64Array(n).fill(stockR);
  const rin = new Float64Array(n);
  const idx = (z) => Math.min(n - 1, Math.max(0, Math.round(-z / dz)));

  const tools = [];
  let zCut = null;

  for (const s of program.sections) {
    const sc = s.moves.filter((m) => m.kind !== 'rapid');
    if (!sc.length) continue;
    const kind = classify(s, sc, rin, rout, idx);
    tools.push({ tool: s.tool, comment: s.comment, kind });

    if (kind === 'drill') {
      const d = toolDiameter(s.comment);
      if (!d) {
        warnings.push(`Инструмент T${s.tool}: не найден диаметр в комментарии`);
        continue;
      }
      const cone = DRILL_WORDS.test(s.comment) ? d / 2 / DRILL_CONE : 0;
      const tip = Math.min(...sc.map((m) => Math.min(m.z1, m.z2)));
      for (let i = 0; i <= idx(tip); i++) {
        const up = -i * dz - tip;
        const rr = cone > 0 && up < cone ? (d / 2) * (up / cone) : d / 2;
        if (rr > rin[i]) rin[i] = rr;
      }
      continue;
    }

    const width = kind === 'outer' && GROOVE_WORDS.test(s.comment) ? grooveWidth(s.comment) : 0;
    const band = Math.round(width / dz);
    const apply = (i, rr) => {
      if (kind === 'inner') {
        if (rr > rin[i]) rin[i] = rr;
        return;
      }
      const v = Math.max(rr, 0);
      const end = Math.min(n - 1, i + band);
      for (let j = i; j <= end; j++) if (v < rout[j]) rout[j] = v;
    };

    let plunge = null;
    for (const m of sc) {
      const radial = m.kind === 'line' && Math.abs(m.z1 - m.z2) < 1e-6 && m.r2 < m.r1;
      const i0 = idx(m.z1);
      const through = kind === 'outer' && radial && m.r2 <= rin[i0] + 0.01;
      // Подрезка торца: снять все перед резцом
      if (through && m.z1 >= -3 && m.z1 <= 0) {
        for (let j = 0; j < i0; j++) rout[j] = Math.min(rout[j], Math.max(m.r2, 0));
        continue;
      }
      const pts = m.kind === 'arc' ? arcPoints(m, dz / 2) : [[m.z1, m.r1], [m.z2, m.r2]];
      for (let k = 1; k < pts.length; k++) cutLine(pts[k - 1], pts[k], kind, dz, n, apply);

      const deep = through || (kind === 'outer' && radial && m.r2 < 3);
      if (deep && m.z1 < -3 && (!plunge || m.r2 < plunge.r)) plunge = { z: m.z1, r: m.r2 };
    }
    zCut = plunge ? plunge.z : null;
  }

  // Плоскость торца берем по соседнему узлу
  rout[0] = rout[1];
  rin[0] = rin[1];

  // Конец детали: отрезка последним инструментом или конец обработки
  const cutOff = zCut !== null;
  const zEnd = cutOff ? zCut : zMin;
  const last = Math.max(1, Math.ceil(-zEnd / dz - 1e-6) - 1);

  const outer = [];
  const inner = [];
  let maxR = 0;
  for (let i = 0; i <= last; i++) {
    outer.push([-i * dz, rout[i]]);
    inner.push([-i * dz, Math.min(rin[i], rout[i])]);
    maxR = Math.max(maxR, rout[i]);
  }
  outer.push([zEnd, rout[last]]);
  inner.push([zEnd, Math.min(rin[last], rout[last])]);

  const so = simplify(outer, 0.02);
  const si = simplify(inner, 0.02);
  const profile = dedupe([...so, ...si.reverse()]);

  if (!cutOff) warnings.push('Отрезка не найдена, длина взята по концу обработки');
  return { profile, length: -zEnd, maxDia: 2 * maxR, stockDia: 2 * stockR, tools, warnings };
}

function classify(s, cuts, rin, rout, idx) {
  if (cuts.every((m) => Math.abs(m.r1) < 0.01 && Math.abs(m.r2) < 0.01)) return 'drill';
  if (INNER_WORDS.test(s.comment)) return 'inner';
  const m = cuts[0];
  const i = idx(Math.min(m.z1, -0.1));
  if (m.r1 >= rout[i]) return 'outer';
  if (rin[i] <= 0) return 'outer';
  if (m.r1 <= rin[i]) return 'inner';
  return m.r1 - rin[i] < rout[i] - m.r1 ? 'inner' : 'outer';
}

function toolDiameter(comment) {
  const m = comment.match(/D\s*(\d+(?:\.\d+)?)/i) || comment.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 0;
}

function grooveWidth(comment) {
  const m = comment.match(/H\s*(\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) : 0;
}

// Отрезок хода: для каждого узла сетки по Z найти радиус резца
function cutLine(a, b, kind, dz, n, apply) {
  const zHi = Math.min(Math.max(a[0], b[0]), 0);
  const zLo = Math.min(a[0], b[0]);
  if (zLo > 0) return;
  const pick = kind === 'inner' ? Math.max : Math.min;
  const i1 = Math.ceil(-zHi / dz - 1e-9);
  const i2 = Math.min(n - 1, Math.floor(-zLo / dz + 1e-9));
  if (Math.abs(a[0] - b[0]) < 1e-9 || i1 > i2) {
    const i = Math.min(n - 1, Math.max(0, Math.round(-zLo / dz)));
    apply(i, pick(a[1], b[1]));
    return;
  }
  for (let i = i1; i <= i2; i++) {
    const t = (-i * dz - a[0]) / (b[0] - a[0]);
    apply(i, a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, t)));
  }
}

// Упрощение ломаной, алгоритм Дугласа-Пекера
function simplify(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [az, ar] = pts[a];
    const dzz = pts[b][0] - az;
    const drr = pts[b][1] - ar;
    const len = Math.hypot(dzz, drr) || 1;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - az) * drr - (pts[i][1] - ar) * dzz) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function dedupe(pts) {
  return pts.filter((p, i) => {
    const q = pts[(i + pts.length - 1) % pts.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6;
  });
}
