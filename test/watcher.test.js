import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/main/store.js';
import { Watcher } from '../src/main/watcher.js';

const parts = fileURLToPath(new URL('../test_parts/', import.meta.url));

// Копирование как в проводнике: время файла сохраняется
function drop(from, to) {
  fs.copyFileSync(from, to);
  fs.utimesSync(to, new Date(2026, 0, 1), new Date(2026, 0, 1));
}

test('десять деталей по очереди попадают в одну партию', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mz-'));
  fs.mkdirSync(path.join(base, 'Prog'));
  fs.mkdirSync(path.join(base, 'result'));
  const store = new Store(base);
  const dirs = { progDir: () => path.join(base, 'Prog'), resultDir: () => path.join(base, 'result') };
  let maxParts = 0;
  const watcher = new Watcher(store, { ...dirs, maxParts: () => maxParts });

  for (let i = 1; i <= 10; i++) {
    const dir = path.join(parts, `detal_${String(i).padStart(2, '0')}`);
    drop(path.join(dir, 'Prog', 'O25.EIA'), path.join(base, 'Prog', 'O25.EIA'));
    drop(path.join(dir, 'result', 'MCR_PRNT.txt'), path.join(base, 'result', 'MCR_PRNT.txt'));
    watcher.tick();
    watcher.tick();
    watcher.tick();
    assert.match(watcher.program.text, new RegExp(`DETAL ${String(i).padStart(2, '0')}`));
  }
  assert.equal(store.history.batches.length, 1);
  assert.equal(store.batch.records.length, 10);
  assert.equal(store.batch.records[6].values[560], 1.423);

  // Другое имя программы: новая партия
  fs.copyFileSync(path.join(base, 'Prog', 'O25.EIA'), path.join(base, 'Prog', 'O26.EIA'));
  fs.utimesSync(path.join(base, 'Prog', 'O26.EIA'), new Date(), new Date());
  watcher.tick();
  assert.equal(store.history.batches.length, 2);
  assert.equal(store.batch.records.length, 0);

  // Предел деталей в партии: лишнее измерение не записывается
  maxParts = 1;
  const result = path.join(base, 'result', 'MCR_PRNT.txt');
  for (const v of ['1.1', '1.2', '1.3']) {
    fs.writeFileSync(result, `560= ${v}\n`);
    watcher.tick();
    watcher.tick();
  }
  assert.equal(store.batch.records.length, 1);
  assert.match(watcher.notice, /Предел тарифа/);
});
