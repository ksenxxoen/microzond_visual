const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);

contextBridge.exposeInMainWorld('api', {
  onState: (fn) => ipcRenderer.on('state', (_e, state) => fn(state)),
  getState: call('get-state'),
  getBatch: call('get-batch'),
  getBatches: call('get-batches'),
  newBatch: call('new-batch'),
  pickFolder: call('pick-folder'),
  saveReport: call('save-report'),
  installLicense: call('install-license'),
  copyCode: call('copy-code'),
  saveCode: call('save-code'),
});
