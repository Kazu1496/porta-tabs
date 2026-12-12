const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('porta', {
  request: (op, id, data) => ipcRenderer.invoke('porta', { op, id, data }),
  onChange: (fn) => ipcRenderer.on('sessions-changed', (_, message) => fn(message)),
});
