'use strict';

// The drawing page may come from the player's PC, so it gets these few buttons and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

const flag = (name) => process.argv.includes(`--navi-${name}`);

contextBridge.exposeInMainWorld('naviApp', {
  streaming: flag('streaming'),
  monitors: flag('monitors'),
  // Control: only these parts of the window stay, { x, y, width, height }; the rest is Moonlight's. null ends it.
  control: (parts) => ipcRenderer.send('control', parts),
  onDraw: (listener) => ipcRenderer.on('draw', () => listener()),
  onEdit: (listener) => ipcRenderer.on('edit', () => listener()),
  tools: (action) => ipcRenderer.send('tools', String(action)),
});
