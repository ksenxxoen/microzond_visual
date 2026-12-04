// Настройки программы и история измерений по станкам в файлах JSON.
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = { paramMin: 500, paramMax: 650, pollMs: 1000, params: {}, machines: [] };

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export class Config {
  constructor(baseDir) {
    this.baseDir = baseDir;
    this.file = path.join(baseDir, 'config.json');
    const saved = readJson(this.file, {});
    this.data = { ...DEFAULTS, ...saved };
    // Старый формат: одна пара папок без списка станков
    if (!this.data.machines.length) {
      this.data.machines = [
        { id: 1, name: 'Станок 1', progDir: saved.progDir || 'Prog', resultDir: saved.resultDir || 'result' },
      ];
    }
    delete this.data.progDir;
    delete this.data.resultDir;
    this.save();
    this.makeDirs();
  }

  get machines() {
    return this.data.machines;
  }

  dir(machine, key) {
    return path.resolve(this.baseDir, machine[key]);
  }

  makeDirs() {
    for (const m of this.machines) {
      for (const key of ['progDir', 'resultDir']) {
        try {
          fs.mkdirSync(this.dir(m, key), { recursive: true });
        } catch {
          // Папка на отключенном диске: станок покажет ошибку
        }
      }
    }
  }

  save() {
    writeJson(this.file, this.data);
  }

  addMachine() {
    const id = Math.max(0, ...this.machines.map((m) => m.id)) + 1;
    const name = `Станок ${id}`;
    this.machines.push({ id, name, progDir: path.join(name, 'Prog'), resultDir: path.join(name, 'result') });
    this.save();
    this.makeDirs();
  }

  removeMachine(id) {
    if (this.machines.length < 2) return;
    this.data.machines = this.machines.filter((m) => m.id !== id);
    this.save();
  }
}

// История одного станка. Данные первого станка лежат в data, остальных в data/mN.
export class Store {
  constructor(baseDir, machineId = 1) {
    this.dataDir = machineId === 1 ? path.join(baseDir, 'data') : path.join(baseDir, 'data', `m${machineId}`);
    this.historyFile = path.join(this.dataDir, 'history.json');
    this.history = readJson(this.historyFile, { lastResultSig: null, batches: [] });
  }

  saveHistory() {
    writeJson(this.historyFile, this.history);
  }

  get batch() {
    return this.history.batches[this.history.batches.length - 1] || null;
  }

  batchById(id) {
    return this.history.batches.find((b) => b.id === id) || null;
  }

  startBatch(program) {
    const id = (this.batch ? this.batch.id : 0) + 1;
    this.history.batches.push({ id, program, startedAt: Date.now(), records: [] });
    this.saveHistory();
  }

  addRecord(values, time, sig) {
    if (!this.batch) this.startBatch(null);
    const records = this.batch.records;
    records.push({ n: records.length + 1, t: time, values });
    this.history.lastResultSig = sig;
    this.saveHistory();
  }

  // Текст программы хранится по партиям, чтобы строить модель в истории
  programFile(id) {
    return path.join(this.dataDir, 'programs', `${id}.txt`);
  }

  saveProgram(id, text) {
    fs.mkdirSync(path.dirname(this.programFile(id)), { recursive: true });
    fs.writeFileSync(this.programFile(id), text, 'latin1');
  }

  loadProgram(id) {
    try {
      return fs.readFileSync(this.programFile(id), 'latin1');
    } catch {
      return null;
    }
  }
}
