import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseProgram } from '../src/core/gcode.js';
import { simulate } from '../src/core/sim.js';
import { controlChart } from '../src/core/spc.js';
import { parseResult } from '../src/core/results.js';

const eia = fs.readFileSync(new URL('../examples/Prog/O25.EIA', import.meta.url), 'latin1');

// Радиус профиля на заданном Z, наружный или внутренний
function radiusAt(profile, z, outer) {
  const hits = [];
  for (let i = 0; i < profile.length; i++) {
    const a = profile[i];
    const b = profile[(i + 1) % profile.length];
    if ((a[0] - z) * (b[0] - z) > 0 || a[0] === b[0]) continue;
    hits.push(a[1] + ((b[1] - a[1]) * (z - a[0])) / (b[0] - a[0]));
  }
  return outer ? Math.max(...hits) : Math.min(...hits);
}

test('разбор программы', () => {
  const p = parseProgram(eia);
  assert.match(p.name, /^O25 SP248-87/);
  assert.deepEqual(p.sections.map((s) => s.tool), [12, 10, 5, 12, 6, 6, 12, 2, 3]);
  assert.equal(p.sections[1].comment, 'SVERLO D20');
});

test('симуляция детали', () => {
  const m = simulate(parseProgram(eia));
  assert.deepEqual(m.tools.map((t) => t.kind),
    ['outer', 'drill', 'drill', 'outer', 'inner', 'inner', 'outer', 'outer', 'outer']);
  assert.equal(m.length, 81.9);
  assert.ok(Math.abs(m.maxDia - 44) < 0.05);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.05, `${a} != ${b}`);
  near(radiusAt(m.profile, -10, true), 22);
  near(radiusAt(m.profile, -10, false), 21);
  near(radiusAt(m.profile, -65, true), 5);
  near(radiusAt(m.profile, -65, false), 0);
  near(radiusAt(m.profile, -80, true), 19.5);
  near(radiusAt(m.profile, -43, true), 16);
  assert.equal(m.warnings.length, 0);
});

test('разбор измерений', () => {
  assert.deepEqual(parseResult('560= 1.334\n561= 31.321\n562= 123.111\n700= 5\n'),
    { 560: 1.334, 561: 31.321, 562: 123.111 });
  assert.equal(parseResult(''), null);
});

test('карта Шухарта', () => {
  const c = controlChart([10, 10.2, 9.9, 10.1, 10, 12]);
  assert.ok(Math.abs(c.mean - 10.3667) < 1e-3);
  const base = [10, 10.1, 9.9, 10.05, 9.95, 10.1, 9.9, 10, 10.05, 9.95, 10, 10.1, 9.9, 10];
  assert.equal(controlChart([...base, 11]).signals[14], 'limit');
  const t = controlChart([10, 9, 10, 9, 10, 10.1, 10.2, 10.3, 10.4, 10.5]);
  assert.equal(t.signals[9], 'trend');
});
