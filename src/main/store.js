// Настройки и история измерений в файлах JSON в рабочей папке.
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  progDir: 'Prog',
  resultDir: 'result',
  paramMin: 500,
  paramMax: 650,
  pollMs: 1000,
  params: {},
};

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

export class Store {
  constructor(baseDir) {
    this.baseDir = baseDir;
    this.configFile = path.join(baseDir, 'config.json');
    this.historyFile = path.join(baseDir, 'data', 'history.json');
    this.config = { ...DEFAULTS, ...readJson(this.configFile, {}) };
    this.history = readJson(this.historyFile, { lastResultSig: null, batches: [] });
    if (!fs.existsSync(this.configFile)) this.saveConfig();
    for (const key of ['progDir', 'resultDir']) fs.mkdirSync(this.dir(key), { recursive: true });
  }

  dir(key) {
    return path.resolve(this.baseDir, this.config[key]);
  }

  saveConfig() {
    writeJson(this.configFile, this.config);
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
    return path.join(this.baseDir, 'data', 'programs', `${id}.txt`);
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
