const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('snip', { image: () => ipcRenderer.invoke('snip-image'), done: (r) => ipcRenderer.send('snip-done', r) });
