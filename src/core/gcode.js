// Разбор токарной программы EIA/ISO в список ходов по инструментам.
// Координаты: z в мм, r радиус в мм (X в программе диаметр).

const WORD = /([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g;

export function parseProgram(text) {
  const sections = [];
  let section = null;
  let name = '';
  let pendingComment = '';
  let motion = 0;
  let cycleZ = null;
  let z = 100;
  let r = 100;

  const open = (tool, comment) => {
    section = { tool, comment, moves: [] };
    sections.push(section);
  };
  const push = (move) => {
    if (!section) open(null, '');
    section.moves.push(move);
  };

  for (const raw of text.split(/\r?\n/)) {
    const comments = [...raw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim());
    const code = raw.replace(/\([^)]*\)/g, '').replace(/;.*$/, '').toUpperCase().trim();

    if (!name && /^O\d+/.test(code)) {
      name = (code.match(/^O\d+/)[0] + ' ' + (comments[0] || '')).trim();
      continue;
    }
    const comment = comments.find((c) => /[A-ZА-Я0-9]/i.test(c));
    if (!code) {
      if (comment) pendingComment = comment;
      continue;
    }

    const w = {};
    const gs = [];
    for (const m of code.matchAll(WORD)) {
      if (m[1] === 'G') gs.push(Number(m[2]));
      else w[m[1]] = Number(m[2]);
    }

    if (w.T !== undefined) {
      const t = String(Math.trunc(w.T));
      const tool = t.length > 2 ? Number(t.slice(0, t.length - 2)) : Number(t);
      open(tool, comment || pendingComment);
      pendingComment = '';
    }

    // Пауза, выход в ноль, задание координат: перемещений нет
    if (gs.includes(4) || gs.includes(28) || gs.includes(50)) continue;

    for (const g of gs) {
      if (g >= 0 && g <= 3) motion = g;
      if (g === 80) cycleZ = null;
    }
    const cycle = gs.some((g) => g >= 81 && g <= 83);

    let tz = z;
    let tr = r;
    if (w.X !== undefined) tr = w.X / 2;
    if (w.U !== undefined) tr = r + w.U / 2;
    if (w.Z !== undefined && !cycle) tz = w.Z;
    if (w.W !== undefined) tz = z + w.W;

    if (cycle || (cycleZ !== null && w.X !== undefined)) {
      // Цикл сверления: подход по X, рабочий ход по Z, возврат
      if (cycle) cycleZ = w.Z !== undefined ? w.Z : cycleZ;
      if (tr !== r) push({ kind: 'rapid', z1: z, r1: r, z2: z, r2: tr });
      r = tr;
      if (cycleZ !== null) push({ kind: 'line', z1: z, r1: r, z2: cycleZ, r2: r });
      continue;
    }

    if (tz === z && tr === r) continue;

    if (motion === 0) {
      push({ kind: 'rapid', z1: z, r1: r, z2: tz, r2: tr });
    } else if (motion === 1) {
      push({ kind: 'line', z1: z, r1: r, z2: tz, r2: tr });
    } else {
      const arc = arcCenter(z, r, tz, tr, motion === 3, w);
      if (arc) push({ kind: 'arc', z1: z, r1: r, z2: tz, r2: tr, ccw: motion === 3, ...arc });
      else push({ kind: 'line', z1: z, r1: r, z2: tz, r2: tr });
    }
    z = tz;
    r = tr;
  }

  return { name, sections };
}

// Центр дуги в плоскости (z, r). G3 против часовой, центр слева от хода.
function arcCenter(z1, r1, z2, r2, ccw, w) {
  if (w.I !== undefined || w.K !== undefined) {
    const cz = z1 + (w.K || 0);
    const cr = r1 + (w.I || 0);
    return { cz, cr, rad: Math.hypot(z1 - cz, r1 - cr) };
  }
  if (w.R === undefined) return null;
  const dz = z2 - z1;
  const dr = r2 - r1;
  const chord = Math.hypot(dz, dr);
  if (chord < 1e-9) return null;
  const rad = Math.max(Math.abs(w.R), chord / 2);
  const h = Math.sqrt(rad * rad - (chord * chord) / 4);
  let side = ccw ? 1 : -1;
  if (w.R < 0) side = -side;
  return {
    cz: (z1 + z2) / 2 + (side * h * -dr) / chord,
    cr: (r1 + r2) / 2 + (side * h * dz) / chord,
    rad,
  };
}

// Дуга в ломаную с шагом не больше step
export function arcPoints(m, step) {
  let a1 = Math.atan2(m.r1 - m.cr, m.z1 - m.cz);
  let a2 = Math.atan2(m.r2 - m.cr, m.z2 - m.cz);
  if (m.ccw && a2 <= a1) a2 += 2 * Math.PI;
  if (!m.ccw && a2 >= a1) a2 -= 2 * Math.PI;
  const n = Math.max(2, Math.ceil((Math.abs(a2 - a1) * m.rad) / step));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a1 + ((a2 - a1) * i) / n;
    pts.push([m.cz + m.rad * Math.cos(a), m.cr + m.rad * Math.sin(a)]);
  }
  pts[n] = [m.z2, m.r2];
  return pts;
}
