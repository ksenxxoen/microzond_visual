import { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './store.js';
import { Watcher } from './watcher.js';

const root = path.resolve(import.meta.dirname, '..', '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// Рабочая папка: рядом с exe, при разработке папка examples
const baseDir =
  process.env.MZ_BASE ||
  process.env.PORTABLE_EXECUTABLE_DIR ||
  (app.isPackaged ? path.dirname(process.execPath) : path.join(root, 'examples'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win = null;
let store = null;
let watcher = null;

function state() {
  return {
    config: {
      progDir: store.dir('progDir'),
      resultDir: store.dir('resultDir'),
      params: store.config.params,
    },
    program: watcher.program,
    batch: store.batch,
    errors: watcher.errors,
  };
}

function send() {
  if (win && !win.isDestroyed()) win.webContents.send('state', state());
}

// Отчет: страница печатается в PDF в скрытом окне
async function saveReport(html, name) {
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

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    backgroundColor: '#191919',
    title: 'Контроль качества деталей',
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs') },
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

    store = new Store(baseDir);
    watcher = new Watcher(store, send);

    ipcMain.handle('get-state', () => state());
    ipcMain.handle('new-batch', () => {
      const b = store.batch;
      store.startBatch(b ? b.program : null);
      send();
    });
    ipcMain.handle('save-report', (_e, html, name) => saveReport(html, name));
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
