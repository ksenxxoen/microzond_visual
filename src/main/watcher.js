// Опрос папок Prog и result. Опрос надежнее событий на сетевых дисках.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseResult } from './results.js';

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
  // isActive: работа разрешена лицензией
  constructor(store, onChange, isActive = () => true) {
    this.store = store;
    this.onChange = onChange;
    this.isActive = isActive;
    this.active = null;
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
    const active = this.isActive();
    const switched = active !== this.active;
    this.active = active;
    if (!active) {
      if (switched) this.onChange();
      return;
    }
    const before = JSON.stringify(this.errors);
    let changed = this.checkProgram() || switched;
    changed = this.checkResult() || changed;
    if (changed || before !== JSON.stringify(this.errors)) this.onChange();
  }

  checkProgram() {
    const { store } = this;
    try {
      const f = latestFile(store.dir('progDir'));
      this.errors.prog = f ? null : 'В папке программ нет файлов';
      if (!f) return false;
      const text = fs.readFileSync(f.file, 'latin1');
      const sig = `${f.name}|${sha1(text)}`;
      if (sig === this.progSig) return false;
      this.progSig = sig;
      this.program = { name: f.name, text };
      // Новая партия только при смене имени файла программы
      if (!store.batch || store.batch.program !== f.name) store.startBatch(f.name);
      store.saveProgram(store.batch.id, text);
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
      if (!f) return false;
      // Содержимое входит в подпись: при копировании время файла не меняется
      const text = fs.readFileSync(f.file, 'latin1');
      const sig = `${f.sig}|${sha1(text)}`;
      if (sig === store.history.lastResultSig) return false;
      // Ждем, пока станок допишет файл: подпись должна совпасть дважды
      if (sig !== this.pendingSig) {
        this.pendingSig = sig;
        return false;
      }
      const { paramMin, paramMax } = store.config;
      const values = parseResult(text, paramMin, paramMax);
      if (!values) return false;
      store.addRecord(values, Date.now(), sig);
      return true;
    } catch {
      this.errors.result = 'Папка результатов недоступна';
      return false;
    }
  }
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}
