// Опрос папок программ и результатов одного станка.
// Опрос надежнее событий на сетевых дисках.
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

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

// opts: progDir(), resultDir() пути папок; paramMin, paramMax диапазон параметров;
// maxParts() предел деталей в партии, 0 без предела; isActive() работа разрешена
export class Watcher {
  constructor(store, opts) {
    this.store = store;
    this.opts = { paramMin: 500, paramMax: 650, maxParts: () => 0, isActive: () => true, ...opts };
    this.program = null;
    this.errors = { prog: null, result: null };
    this.notice = null;
    this.active = null;
    this.reset();
  }

  reset() {
    this.progSig = null;
    this.pendingSig = null;
  }

  // Возвращает true, если данные или состояние изменились
  tick() {
    const active = this.opts.isActive();
    const switched = active !== this.active;
    this.active = active;
    if (!active) return switched;
    const before = JSON.stringify([this.errors, this.notice]);
    let changed = this.checkProgram() || switched;
    changed = this.checkResult() || changed;
    return changed || before !== JSON.stringify([this.errors, this.notice]);
  }

  checkProgram() {
    const { store } = this;
    try {
      const f = latestFile(this.opts.progDir());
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
    const max = this.opts.maxParts();
    const full = Boolean(max && store.batch && store.batch.records.length >= max);
    this.notice = full ? `Предел тарифа: ${max} деталей в партии. Начните новую партию.` : null;
    try {
      const f = latestFile(this.opts.resultDir());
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
      const values = parseResult(text, this.opts.paramMin, this.opts.paramMax);
      if (!values) return false;
      // Партия заполнена: измерение пропускается
      if (full) {
        store.history.lastResultSig = sig;
        store.saveHistory();
        return false;
      }
      store.addRecord(values, Date.now(), sig);
      return true;
    } catch {
      this.errors.result = 'Папка результатов недоступна';
      return false;
    }
  }
}
