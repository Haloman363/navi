'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('home', {
  call: (action, arg) => ipcRenderer.invoke('home', action, arg),
  onState: (fn) => ipcRenderer.on('state', (_event, state) => fn(state)),
});
