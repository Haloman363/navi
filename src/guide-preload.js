'use strict';

// The drawing page comes from the player's PC, so it gets these few buttons and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

const flag = (name) => process.argv.includes(`--navi-${name}`);

contextBridge.exposeInMainWorld('naviApp', {
  streaming: flag('streaming'),
  monitors: flag('monitors'),
  tools: (action) => ipcRenderer.send('tools', String(action)),
});
