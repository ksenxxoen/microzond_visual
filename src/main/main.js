import { app, BrowserWindow, Menu, clipboard, ipcMain, protocol, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Core } from './core.js';
import { Config, Store } from './store.js';
import { Watcher } from './watcher.js';

const root = path.resolve(import.meta.dirname, '..', '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
// Цвета рамки окна по схемам, высота равна шапке интерфейса
const THEMES = {
  dark: { page: '#0e1114', color: '#161a1f', symbolColor: '#e8ecef' },
  light: { page: '#d9dee3', color: '#f5f7f9', symbolColor: '#12171b' },
};
const BAR = 56;
const BAD_NAME = /[\\/:*?"<>|]/;

// Рабочая папка: Документы после установки, examples при разработке
const baseDir =
  process.env.MZ_BASE ||
  (app.isPackaged ? path.join(app.getPath('documents'), 'MicrozondVisual') : path.join(root, 'examples'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win = null;
let config = null;
let core = null;
// Станки: настройки, история и слежение за папками
let units = [];

const models = new Map();
const charts = new Map();

function syncUnits() {
  const old = new Map(units.map((u) => [u.machine.id, u]));
  units = config.machines.map((machine, i) => {
    const unit = old.get(machine.id) || { store: new Store(baseDir, machine.id) };
    unit.machine = machine;
    unit.index = i + 1;
    unit.watcher ||= new Watcher(unit.store, {
      progDir: () => config.dir(unit.machine, 'progDir'),
      resultDir: () => config.dir(unit.machine, 'resultDir'),
      paramMin: config.data.paramMin,
      paramMax: config.data.paramMax,
      maxParts: () => core.license().maxParts,
      isActive: () => !locked(unit),
    });
    return unit;
  });
}

// Станок вне лицензии или сверх предела тарифа не работает
function locked(unit) {
  const lic = core.license();
  return !lic.valid || (lic.maxMachines !== 0 && unit.index > lic.maxMachines);
}

function unitById(id) {
  return units.find((u) => u.machine.id === id) || units[0];
}

function tick() {
  let changed = false;
  for (const unit of units) changed = unit.watcher.tick() || changed;
  if (changed) send();
}

function modelFor(unit, text) {
  if (!text) return null;
  const key = unit.index + crypto.createHash('sha1').update(text).digest('hex');
  if (!models.has(key)) {
    const model = core.model(unit.index, text);
    if (!model) return null;
    if (models.size > 300) models.clear();
    models.set(key, model);
  }
  return models.get(key);
}

// Карты по всем параметрам партии. Выход за допуск считается сигналом.
function chartsFor(unit, batch) {
  const key = `${unit.machine.id}:${batch.id}:${batch.records.length}`;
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
    const stat = core.chart(unit.index, series[id].values);
    if (!stat) return {};
    const spec = config.data.params[id] || {};
    stat.signals = stat.signals.map((s, i) => {
      const v = series[id].values[i];
      if (spec.usl !== undefined && v > spec.usl) return 'high';
      if (spec.lsl !== undefined && v < spec.lsl) return 'low';
      return s;
    });
    stat.parts = series[id].parts;
    out[id] = stat;
  }
  if (charts.size > 300) charts.clear();
  charts.set(key, out);
  return out;
}

// Номера деталей партии, у которых есть сигнал
function alarmParts(stats) {
  const parts = new Set();
  for (const stat of Object.values(stats)) {
    stat.signals.forEach((s, i) => s && parts.add(stat.parts[i]));
  }
  return parts;
}

function batchDetail(machineId, id) {
  const unit = unitById(machineId);
  const batch = unit.store.batchById(id) || unit.store.batch;
  if (!batch || locked(unit)) return null;
  return {
    id: batch.id,
    machine: unit.machine.name,
    program: batch.program,
    startedAt: batch.startedAt,
    current: batch === unit.store.batch,
    records: batch.records,
    charts: chartsFor(unit, batch),
    model: modelFor(unit, unit.store.loadProgram(batch.id)),
  };
}

// Партии всех станков для общего списка
function batchList() {
  return units
    .filter((unit) => !locked(unit))
    .flatMap((unit) => {
      const { store } = unit;
      return store.history.batches
        .filter((b) => b.records.length || b === store.batch)
        .map((b) => ({
          id: b.id,
          machineId: unit.machine.id,
          machine: unit.machine.name,
          program: b.program,
          startedAt: b.startedAt,
          lastAt: b.records.length ? b.records[b.records.length - 1].t : null,
          count: b.records.length,
          alarms: alarmParts(chartsFor(unit, b)).size,
          current: b === store.batch,
          model: modelFor(unit, store.loadProgram(b.id)),
        }));
    });
}

function state() {
  return {
    license: core.license(),
    config: { baseDir, params: config.data.params, theme: theme(), version: app.getVersion() },
    machines: units.map((unit) => {
      const batch = unit.store.batch;
      const off = locked(unit);
      const last = batch && batch.records.length ? batch.records[batch.records.length - 1].n : null;
      return {
        id: unit.machine.id,
        name: unit.machine.name,
        progDir: config.dir(unit.machine, 'progDir'),
        resultDir: config.dir(unit.machine, 'resultDir'),
        locked: off,
        currentId: batch ? batch.id : null,
        count: batch ? batch.records.length : 0,
        // Сигнал на последней детали текущей партии
        alarm: !off && last !== null && alarmParts(chartsFor(unit, batch)).has(last),
        errors: unit.watcher.errors,
        notice: unit.watcher.notice,
      };
    }),
  };
}

function theme() {
  return config.data.theme === 'light' ? 'light' : 'dark';
}

function overlay() {
  const t = THEMES[theme()];
  return { color: t.color, symbolColor: t.symbolColor, height: BAR };
}

async function isDir(dir) {
  try {
    return (await fs.promises.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

// Быстрые места для окна выбора: рабочая папка, документы, диски
async function places() {
  const out = [
    { name: 'Рабочая папка', path: baseDir },
    { name: 'Документы', path: app.getPath('documents') },
    { name: 'Рабочий стол', path: app.getPath('desktop') },
  ];
  if (process.platform !== 'win32') return [...out, { name: 'Корень', path: '/' }];
  // Отключенный сетевой диск может долго не отвечать, ждем недолго
  const probe = (root) =>
    Promise.race([
      fs.promises.access(root).then(() => true, () => false),
      new Promise((done) => setTimeout(() => done(false), 1500)),
    ]);
  const roots = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`);
  const found = await Promise.all(roots.map(probe));
  return [...out, ...roots.filter((_r, i) => found[i]).map((r) => ({ name: `Диск ${r.slice(0, 2)}`, path: r }))];
}

// Содержимое папки для окна выбора. exts: какие файлы показывать.
async function listDir(dir, exts) {
  const full = path.resolve(String(dir));
  try {
    const items = await fs.promises.readdir(full, { withFileTypes: true });
    const text = (a, b) => a.localeCompare(b, 'ru', { numeric: true });
    const shown = items.filter((i) => !i.name.startsWith('.') && !i.name.startsWith('$'));
    const dirs = shown.filter((i) => i.isDirectory()).map((i) => i.name).sort(text);
    const files = shown
      .filter((i) => i.isFile() && exts && exts.includes(path.extname(i.name).slice(1).toLowerCase()))
      .map((i) => i.name)
      .sort(text);
    const parent = path.dirname(full);
    return { path: full, parent: parent === full ? null : parent, sep: path.sep, dirs: dirs.slice(0, 2000), files: files.slice(0, 2000) };
  } catch {
    return { path: full, error: 'Папка недоступна' };
  }
}

function send() {
  if (win && !win.isDestroyed()) win.webContents.send('state', state());
}

// Отчет: страница печатается в PDF в скрытом окне
async function saveReport(html, file) {
  if (!core.license().valid || path.extname(String(file)).toLowerCase() !== '.pdf') return null;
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
    await fs.promises.writeFile(file, pdf);
  } finally {
    hidden.destroy();
    fs.promises.unlink(page).catch(() => {});
  }
  shell.openPath(file);
  return file;
}

// Ставит файл лицензии, возвращает итог проверки
function installLicense(file) {
  if (path.extname(String(file)).toLowerCase() !== '.lic' || fs.statSync(file).size > 65536) return null;
  fs.copyFileSync(file, path.join(baseDir, 'license.lic'));
  core.refresh();
  tick();
  send();
  const lic = core.license();
  return { valid: lic.valid, reason: lic.reason };
}

function saveCode(file) {
  if (path.extname(String(file)).toLowerCase() !== '.txt') return false;
  fs.writeFileSync(file, core.license().code + '\r\n');
  return true;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1180,
    minHeight: 700,
    show: false,
    backgroundColor: THEMES[theme()].page,
    title: 'Контроль качества деталей',
    // Своя шапка вместо рамки Windows, кнопки окна в цвет схемы
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(),
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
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
    config = new Config(baseDir);
    core = new Core(baseDir);
    syncUnits();

    ipcMain.handle('get-state', () => state());
    ipcMain.handle('get-batch', (_e, machineId, id) => batchDetail(machineId, id));
    ipcMain.handle('get-batches', () => batchList());
    ipcMain.handle('new-batch', (_e, machineId) => {
      const unit = unitById(machineId);
      if (locked(unit)) return;
      const b = unit.store.batch;
      unit.store.startBatch(b ? b.program : null);
      if (unit.watcher.program) unit.store.saveProgram(unit.store.batch.id, unit.watcher.program.text);
      tick();
      send();
    });
    ipcMain.handle('save-report', (_e, html, name) => saveReport(html, name));
    ipcMain.handle('install-license', (_e, file) => installLicense(file));
    ipcMain.handle('copy-code', () => clipboard.writeText(core.license().code));
    ipcMain.handle('save-code', (_e, file) => saveCode(file));
    ipcMain.handle('set-theme', (_e, name) => {
      config.data.theme = name === 'light' ? 'light' : 'dark';
      config.save();
      try {
        win.setTitleBarOverlay(overlay());
        win.setBackgroundColor(THEMES[theme()].page);
      } catch {
        // Рамка без поддержки цвета: схема интерфейса все равно меняется
      }
      send();
    });
    ipcMain.handle('fs-places', () => places());
    ipcMain.handle('fs-list', (_e, dir, exts) => listDir(dir, exts));
    ipcMain.handle('fs-mkdir', async (_e, dir, name) => {
      const clean = String(name).trim();
      if (!clean || BAD_NAME.test(clean) || clean.length > 100) return null;
      const full = path.join(String(dir), clean);
      try {
        await fs.promises.mkdir(full);
        return full;
      } catch {
        return null;
      }
    });

    ipcMain.handle('add-machine', () => {
      const max = core.license().maxMachines;
      if (max !== 0 && config.machines.length >= max) return false;
      config.addMachine();
      syncUnits();
      send();
      return true;
    });
    ipcMain.handle('remove-machine', (_e, id) => {
      config.removeMachine(id);
      syncUnits();
      send();
    });
    ipcMain.handle('rename-machine', (_e, id, name) => {
      const unit = unitById(id);
      unit.machine.name = String(name).trim().slice(0, 40) || unit.machine.name;
      config.save();
      send();
    });
    ipcMain.handle('set-folder', async (_e, id, kind, dir) => {
      const unit = unitById(id);
      const full = path.resolve(String(dir));
      if (!(await isDir(full))) return false;
      unit.machine[kind === 'prog' ? 'progDir' : 'resultDir'] = full;
      config.save();
      unit.watcher.reset();
      tick();
      send();
      return true;
    });

    createWindow();
    tick();
    setInterval(tick, config.data.pollMs);
  });
  app.on('window-all-closed', () => app.quit());
}
