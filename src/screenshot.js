// Take a screenshot: Inkpad steps aside, every display freezes, and you drag
// over the part you want. Resolves to PNG bytes, null (cancelled) or 'denied'.
const { BrowserWindow, desktopCapturer, ipcMain, screen, systemPreferences } = require('electron');
const path = require('path');
const isMac = process.platform === 'darwin';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let busy = false;

module.exports = async function takeScreenshot(win) {
  if (busy) return null;
  busy = true;
  const full = win.isFullScreen();
  try {
    if (isMac && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      // Asking once makes macOS show its own prompt and list Inkpad in System Settings.
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {});
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') return 'denied';
    }
    if (full) { const left = new Promise((r) => win.once('leave-full-screen', r)); win.setFullScreen(false); await Promise.race([left, wait(3000)]); }
    win.hide();
    await wait(350); // let the window finish disappearing
    const displays = screen.getAllDisplays();
    const size = displays.reduce((m, d) => ({ width: Math.max(m.width, Math.round(d.size.width * d.scaleFactor)), height: Math.max(m.height, Math.round(d.size.height * d.scaleFactor)) }), { width: 1, height: 1 });
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const shots = displays.map((d, i) => ({ d, img: (sources.find((s) => s.display_id === String(d.id)) || sources[i])?.thumbnail })).filter((s) => s.img && !s.img.isEmpty());
    if (!shots.length) throw new Error('No screen could be captured');
    return await choose(shots);
  } finally {
    busy = false;
    if (!win.isDestroyed()) { win.show(); win.focus(); if (full) win.setFullScreen(true); }
  }
};

function choose(shots) {
  return new Promise((resolve) => {
    const open = new Map(); // webContents id -> shot
    const wins = [];
    const finish = (r) => {
      ipcMain.removeHandler('snip-image'); ipcMain.removeAllListeners('snip-done');
      for (const w of wins) if (!w.isDestroyed()) w.destroy();
      resolve(r);
    };
    ipcMain.handle('snip-image', (e) => { const s = open.get(e.sender.id); return s && new Uint8Array(s.img.toJPEG(92)); });
    ipcMain.on('snip-done', (e, r) => {
      const s = open.get(e.sender.id);
      if (!s) return;
      if (!r) return finish(null);
      const { width, height } = s.img.getSize(), kx = width / s.d.size.width, ky = height / s.d.size.height;
      const x = Math.min(width - 1, Math.max(0, Math.round(r.x * kx))), y = Math.min(height - 1, Math.max(0, Math.round(r.y * ky)));
      const box = { x, y, width: Math.max(1, Math.min(width - x, Math.round(r.w * kx))), height: Math.max(1, Math.min(height - y, Math.round(r.h * ky))) };
      finish(new Uint8Array(s.img.crop(box).toPNG()));
    });
    for (const s of shots) {
      const w = new BrowserWindow({
        ...s.d.bounds, show: false, frame: false, resizable: false, movable: false, skipTaskbar: true, hasShadow: false, roundedCorners: false,
        enableLargerThanScreen: true, backgroundColor: '#000000', title: 'Inkpad screenshot',
        webPreferences: { preload: path.join(__dirname, 'snip-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
      });
      wins.push(w); open.set(w.webContents.id, s);
      w.setAlwaysOnTop(true, 'screen-saver');
      w.webContents.on('will-navigate', (e) => e.preventDefault());
      w.webContents.on('render-process-gone', () => finish(null));
      w.on('close', () => finish(null));
      w.once('ready-to-show', () => { w.setBounds(s.d.bounds); w.show(); if (s === shots[0]) w.focus(); });
      w.loadFile(path.join(__dirname, 'snip.html'));
    }
  });
}
