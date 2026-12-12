const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('porta', {
  request: (op, id, data) => ipcRenderer.invoke('porta', { op, id, data }),
  onTabs: (fn) => ipcRenderer.on('tabs', (_, state, action) => fn(state, action)),
});
