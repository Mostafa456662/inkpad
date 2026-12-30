const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const api = { isMac: process.platform === 'darwin' };
for (const ch of ['list', 'search', 'mkdir', 'move', 'load', 'save', 'rename', 'trash', 'reveal', 'openDialog', 'export', 'copyImage', 'fullscreen', 'title', 'ready', 'addAsset', 'asset', 'importDialog', 'fromHeic', 'pdfData', 'screenshot', 'paste']) api[ch] = call(ch);
api.onCmd = (f) => ipcRenderer.on('cmd', (_e, c) => f(c));
api.onOpenPath = (f) => ipcRenderer.on('open-path', (_e, p) => f(p));
api.onFlush = (f) => ipcRenderer.on('flush', () => f().then((ok) => ipcRenderer.send('flushed', ok), () => ipcRenderer.send('flushed', false)));
contextBridge.exposeInMainWorld('native', api);
