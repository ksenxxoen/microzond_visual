// Настройки и история измерений в файлах JSON рядом с программой.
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

  startBatch(program, programHash) {
    const id = (this.batch ? this.batch.id : 0) + 1;
    this.history.batches.push({ id, program, programHash, startedAt: Date.now(), records: [] });
    this.saveHistory();
  }

  addRecord(values, time, sig) {
    if (!this.batch) this.startBatch(null, null);
    const records = this.batch.records;
    records.push({ n: records.length + 1, t: time, values });
    this.history.lastResultSig = sig;
    this.saveHistory();
  }
}
