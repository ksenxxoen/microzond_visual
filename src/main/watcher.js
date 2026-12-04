// Опрос папок Prog и result. Опрос надежнее событий на сетевых дисках.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseResult } from '../core/results.js';

// Самый свежий файл в папке
function latestFile(dir) {
  let best = null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || e.name.startsWith('.')) continue;
    const file = path.join(dir, e.name);
    const st = fs.statSync(file);
    if (!best || st.mtimeMs > best.mtimeMs) {
      best = { file, name: e.name, mtimeMs: st.mtimeMs, size: st.size };
    }
  }
  if (best) best.sig = `${best.name}|${Math.round(best.mtimeMs)}|${best.size}`;
  return best;
}

export class Watcher {
  constructor(store, onChange) {
    this.store = store;
    this.onChange = onChange;
    this.program = null;
    this.errors = { prog: null, result: null };
    this.reset();
  }

  reset() {
    this.progSig = null;
    this.pendingSig = null;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), this.store.config.pollMs);
  }

  tick() {
    const before = JSON.stringify(this.errors);
    let changed = this.checkProgram();
    changed = this.checkResult() || changed;
    if (changed || before !== JSON.stringify(this.errors)) this.onChange();
  }

  checkProgram() {
    const { store } = this;
    try {
      const f = latestFile(store.dir('progDir'));
      this.errors.prog = f ? null : 'В папке программ нет файлов';
      if (!f || f.sig === this.progSig) return false;
      const text = fs.readFileSync(f.file, 'latin1');
      const hash = crypto.createHash('sha1').update(text).digest('hex');
      this.progSig = f.sig;
      this.program = { name: f.name, text };
      // Новая программа: новая партия
      if (!store.batch || store.batch.programHash !== hash) store.startBatch(f.name, hash);
      return true;
    } catch {
      this.errors.prog = 'Папка программ недоступна';
      return false;
    }
  }

  checkResult() {
    const { store } = this;
    try {
      const f = latestFile(store.dir('resultDir'));
      this.errors.result = f ? null : 'В папке результатов нет файлов';
      if (!f || f.sig === store.history.lastResultSig) return false;
      // Ждем, пока станок допишет файл: размер и время должны совпасть дважды
      if (f.sig !== this.pendingSig) {
        this.pendingSig = f.sig;
        return false;
      }
      const { paramMin, paramMax } = store.config;
      const values = parseResult(fs.readFileSync(f.file, 'latin1'), paramMin, paramMax);
      if (!values) return false;
      store.addRecord(values, Math.round(f.mtimeMs), f.sig);
      return true;
    } catch {
      this.errors.result = 'Папка результатов недоступна';
      return false;
    }
  }
}
