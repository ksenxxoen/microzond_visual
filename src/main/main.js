import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, protocol, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Core } from './core.js';
import { Store } from './store.js';
import { Watcher } from './watcher.js';

const root = path.resolve(import.meta.dirname, '..', '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// Рабочая папка: Документы после установки, examples при разработке
const baseDir =
  process.env.MZ_BASE ||
  (app.isPackaged ? path.join(app.getPath('documents'), 'MicrozondVisual') : path.join(root, 'examples'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win = null;
let store = null;
let watcher = null;
let core = null;

const models = new Map();
const charts = new Map();

function modelFor(text) {
  if (!text) return null;
  const key = crypto.createHash('sha1').update(text).digest('hex');
  if (!models.has(key)) {
    const model = core.model(text);
    if (!model) return null;
    models.set(key, model);
  }
  return models.get(key);
}

// Карты по всем параметрам партии. Выход за допуск считается сигналом.
function chartsFor(batch) {
  const key = `${batch.id}:${batch.records.length}`;
  if (charts.has(key)) return charts.get(key);
  const series = {};
  for (const rec of batch.records) {
    for (const id of Object.keys(rec.values)) {
      (series[id] ||= { parts: [], values: [] });
      series[id].parts.push(rec.n);
      series[id].values.push(rec.values[id]);
    }
  }
  const out = {};
  for (const id of Object.keys(series)) {
    const stat = core.chart(series[id].values);
    if (!stat) return {};
    const spec = store.config.params[id] || {};
    stat.signals = stat.signals.map((s, i) => {
      const v = series[id].values[i];
      if (spec.usl !== undefined && v > spec.usl) return 'high';
      if (spec.lsl !== undefined && v < spec.lsl) return 'low';
      return s;
    });
    stat.parts = series[id].parts;
    out[id] = stat;
  }
  if (charts.size > 200) charts.clear();
  charts.set(key, out);
  return out;
}

function alarmCount(stats) {
  const parts = new Set();
  for (const stat of Object.values(stats)) {
    stat.signals.forEach((s, i) => s && parts.add(stat.parts[i]));
  }
  return parts.size;
}

function batchDetail(id) {
  const batch = store.batchById(id) || store.batch;
  if (!batch || !core.license().valid) return null;
  return {
    id: batch.id,
    program: batch.program,
    startedAt: batch.startedAt,
    current: batch === store.batch,
    records: batch.records,
    charts: chartsFor(batch),
    model: modelFor(store.loadProgram(batch.id)),
  };
}

function batchList() {
  const lic = core.license();
  if (!lic.valid || !lic.features.includes('history')) return [];
  return store.history.batches
    .filter((b) => b.records.length || b === store.batch)
    .map((b) => ({
      id: b.id,
      program: b.program,
      startedAt: b.startedAt,
      lastAt: b.records.length ? b.records[b.records.length - 1].t : null,
      count: b.records.length,
      alarms: alarmCount(chartsFor(b)),
      current: b === store.batch,
      model: modelFor(store.loadProgram(b.id)),
    }))
    .reverse();
}

function state() {
  return {
    license: core.license(),
    config: {
      baseDir,
      progDir: store.dir('progDir'),
      resultDir: store.dir('resultDir'),
      params: store.config.params,
    },
    currentId: store.batch ? store.batch.id : null,
    errors: watcher.errors,
  };
}

function send() {
  if (win && !win.isDestroyed()) win.webContents.send('state', state());
}

// Отчет: страница печатается в PDF в скрытом окне
async function saveReport(html, name) {
  if (!core.license().features.includes('report')) return null;
  const res = await dialog.showSaveDialog(win, {
    defaultPath: path.join(baseDir, name),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (res.canceled || !res.filePath) return null;
  const page = path.join(app.getPath('temp'), `mz-report-${Date.now()}.html`);
  const hidden = new BrowserWindow({ show: false });
  try {
    await fs.promises.writeFile(page, html);
    await hidden.loadFile(page);
    const pdf = await hidden.webContents.printToPDF({
      pageSize: 'A4',
      landscape: true,
      printBackground: true,
    });
    await fs.promises.writeFile(res.filePath, pdf);
  } finally {
    hidden.destroy();
    fs.promises.unlink(page).catch(() => {});
  }
  shell.openPath(res.filePath);
  return res.filePath;
}

async function installLicense() {
  const res = await dialog.showOpenDialog(win, {
    title: 'Файл лицензии',
    filters: [{ name: 'Лицензия', extensions: ['lic'] }],
    properties: ['openFile'],
  });
  if (res.canceled) return;
  fs.copyFileSync(res.filePaths[0], path.join(baseDir, 'license.lic'));
  core.refresh();
  watcher.tick();
  send();
}

async function saveCode() {
  const res = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('desktop'), 'Код компьютера.txt'),
    filters: [{ name: 'Текст', extensions: ['txt'] }],
  });
  if (!res.canceled && res.filePath) fs.writeFileSync(res.filePath, core.license().code + '\r\n');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    backgroundColor: '#191919',
    title: 'Контроль качества деталей',
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      devTools: !app.isPackaged,
    },
  });
  win.maximize();
  win.loadURL('app://local/src/renderer/index.html');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => win && win.focus());
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);

    // Файлы интерфейса отдаем через свою схему, чтобы работали модули
    protocol.handle('app', async (req) => {
      const file = path.normalize(path.join(root, decodeURIComponent(new URL(req.url).pathname)));
      if (!file.startsWith(root)) return new Response('', { status: 403 });
      try {
        const body = await fs.promises.readFile(file);
        const type = MIME[path.extname(file)] || 'application/octet-stream';
        return new Response(body, { headers: { 'content-type': type } });
      } catch {
        return new Response('', { status: 404 });
      }
    });

    fs.mkdirSync(baseDir, { recursive: true });
    store = new Store(baseDir);
    core = new Core(baseDir);
    watcher = new Watcher(store, send, () => core.license().valid);

    ipcMain.handle('get-state', () => state());
    ipcMain.handle('get-batch', (_e, id) => batchDetail(id));
    ipcMain.handle('get-batches', () => batchList());
    ipcMain.handle('new-batch', () => {
      if (!core.license().valid) return;
      const b = store.batch;
      store.startBatch(b ? b.program : null);
      if (watcher.program) store.saveProgram(store.batch.id, watcher.program.text);
      send();
    });
    ipcMain.handle('save-report', (_e, html, name) => saveReport(html, name));
    ipcMain.handle('install-license', () => installLicense());
    ipcMain.handle('copy-code', () => clipboard.writeText(core.license().code));
    ipcMain.handle('save-code', () => saveCode());
    ipcMain.handle('pick-folder', async (_e, kind) => {
      const key = kind === 'prog' ? 'progDir' : 'resultDir';
      const res = await dialog.showOpenDialog(win, {
        defaultPath: store.dir(key),
        properties: ['openDirectory'],
      });
      if (res.canceled) return;
      store.config[key] = res.filePaths[0];
      store.saveConfig();
      watcher.reset();
      watcher.tick();
      send();
    });

    createWindow();
    watcher.start();
  });
  app.on('window-all-closed', () => app.quit());
}
