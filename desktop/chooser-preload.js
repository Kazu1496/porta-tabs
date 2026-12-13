'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
  onState: (fn) => ipcRenderer.on('picker:state', (_event, state) => fn(state)),
  send: (action) => ipcRenderer.send('picker:action', action),
});
