const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  onState: (fn) => ipcRenderer.on('state', (_e, state) => fn(state)),
  newBatch: () => ipcRenderer.invoke('new-batch'),
  pickFolder: (kind) => ipcRenderer.invoke('pick-folder', kind),
});
