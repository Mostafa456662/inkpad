const { app, BrowserWindow, Menu, ipcMain, dialog, shell, clipboard, nativeImage } = require('electron');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const takeScreenshot = require('./screenshot.js');

const isMac = process.platform === 'darwin';
const EXT = '.inkpad';
// The home folder needs no macOS privacy prompt, unlike Documents.
const DIR = process.env.INKPAD_DIR || path.join(app.getPath('home'), 'Inkpad');

let win = null;
let pendingOpen = null;
let closing = false;

const cleanName = (s) =>
  String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/^\.+/, '').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '') || 'Untitled';

function checkPath(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p) || path.extname(p).toLowerCase() !== EXT) throw new Error('Not an Inkpad notebook');
  return p;
}
const exists = (p) => fs.access(p).then(() => true, () => false);
async function freePath(dir, name) {
  for (let i = 1; ; i++) {
    const p = path.join(dir, name + (i > 1 ? ` ${i}` : '') + EXT);
    if (!(await exists(p))) return p;
  }
}
// Write beside the target, then swap, so a crash can never leave half a notebook.
async function atomicWrite(p, data) {
  const tmp = p + '.tmp';
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, p);
}

// Folder operations stay inside the Inkpad folder and never touch its root.
function inLibrary(p, allowRoot) {
  p = path.resolve(String(p || DIR));
  const rel = path.relative(DIR, p);
  if (rel === '' ? !allowRoot : rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Outside the Inkpad folder');
  return p;
}
const isBook = (f) => path.extname(f).toLowerCase() === EXT;
const bookName = (f) => path.basename(f, path.extname(f));
async function readFolder(dir) {
  const folders = [], books = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) folders.push({ path: p, name: e.name });
    else if (e.isFile() && isBook(e.name)) {
      const st = await fs.stat(p).catch(() => null);
      if (st) books.push({ path: p, name: bookName(e.name), mtime: st.mtimeMs });
    }
  }
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
  folders.sort((a, b) => byName(a.name, b.name));
  books.sort((a, b) => b.mtime - a.mtime);
  return { folders, books };
}
ipcMain.handle('list', async (_e, dir) => {
  await fs.mkdir(DIR, { recursive: true });
  dir = inLibrary(dir, true);
  const r = await readFolder(dir);
  for (const f of r.folders) {
    const c = await readFolder(f.path).catch(() => ({ folders: [], books: [] }));
    f.items = c.folders.length + c.books.length;
  }
  return { root: DIR, dir, rel: path.relative(DIR, dir).split(path.sep).filter(Boolean), ...r };
});
ipcMain.handle('search', async (_e, q) => {
  await fs.mkdir(DIR, { recursive: true });
  q = String(q || '').toLocaleLowerCase();
  const out = { folders: [], books: [] }, queue = [DIR];
  while (queue.length) {
    const dir = queue.shift(), r = await readFolder(dir).catch(() => ({ folders: [], books: [] }));
    const where = path.relative(DIR, dir).split(path.sep).filter(Boolean).join(' › ');
    for (const k of ['folders', 'books']) for (const x of r[k]) if (x.name.toLocaleLowerCase().includes(q)) out[k].push({ ...x, where });
    queue.push(...r.folders.map((f) => f.path));
  }
  out.books.sort((a, b) => b.mtime - a.mtime);
  return out;
});
async function freeFolder(dir, name) {
  for (let i = 1; ; i++) { const p = path.join(dir, name + (i > 1 ? ` ${i}` : '')); if (!(await exists(p))) return p; }
}
ipcMain.handle('mkdir', async (_e, dir, name) => {
  const p = await freeFolder(inLibrary(dir, true), cleanName(name));
  await fs.mkdir(p, { recursive: true });
  return p;
});
ipcMain.handle('move', async (_e, from, dir) => {
  from = inLibrary(from); dir = inLibrary(dir, true);
  if (path.dirname(from) === dir) return from;
  if (dir === from || dir.startsWith(from + path.sep)) throw new Error('A folder cannot go inside itself');
  const folder = (await fs.stat(from)).isDirectory();
  const to = folder ? await freeFolder(dir, path.basename(from)) : await freePath(dir, bookName(from));
  await fs.rename(from, to);
  return to;
});
// PDFs and images live inside the notebook file, so it can be moved or shared as one piece.
// They are held here, named by their contents, and the page only refers to them.
const assets = new Map(); // id -> { type, data (base64) }
const ASSET_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'];
ipcMain.handle('addAsset', (_e, type, bytes) => {
  if (!ASSET_TYPES.includes(type)) throw new Error('Unknown file type');
  const buf = Buffer.from(bytes), id = crypto.createHash('sha256').update(buf).digest('hex');
  if (!assets.has(id)) assets.set(id, { type, data: buf.toString('base64') });
  return id;
});
ipcMain.handle('asset', (_e, id) => {
  const a = assets.get(id);
  if (!a) throw new Error('Missing file');
  return { type: a.type, bytes: new Uint8Array(Buffer.from(a.data, 'base64')) };
});
// `keep` lists files the clipboard still needs from the notebook being closed.
ipcMain.handle('load', async (_e, p, keep) => {
  const text = await fs.readFile(checkPath(p), 'utf8');
  let out = text, found = {};
  if (text.includes('"assets":')) {
    const d = JSON.parse(text);
    found = d.assets || {}; delete d.assets;
    out = JSON.stringify(d);
  }
  for (const id of assets.keys()) if (!(keep || []).includes(id)) assets.delete(id);
  for (const [id, a] of Object.entries(found)) if (/^[0-9a-f]{64}$/.test(id) && a && ASSET_TYPES.includes(a.type) && typeof a.data === 'string') assets.set(id, { type: a.type, data: a.data });
  return out;
});
ipcMain.handle('importDialog', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDFs and images', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', ...(isMac ? ['heic', 'heif'] : [])] }] });
  if (r.canceled) return [];
  return Promise.all(r.filePaths.map(async (p) => ({ name: path.basename(p), bytes: new Uint8Array(await fs.readFile(p)) })));
});
// iPhone photos: the Mac can read them, the page cannot.
ipcMain.handle('fromHeic', async (_e, bytes) => {
  if (!isMac) throw new Error('Not supported here');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkpad-')), a = path.join(dir, 'in.heic'), b = path.join(dir, 'out.jpg');
  try {
    await fs.writeFile(a, Buffer.from(bytes));
    await new Promise((ok, no) => execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', a, '--out', b], (e) => (e ? no(e) : ok())));
    return new Uint8Array(await fs.readFile(b));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
const PDF_DATA = { cMapUrl: 'cmaps', standardFontDataUrl: 'fonts', wasmUrl: 'wasm' };
ipcMain.handle('pdfData', async (_e, kind, name) => {
  if (!Object.hasOwn(PDF_DATA, kind) || !/^[\w.-]+$/.test(name)) throw new Error('Unknown file');
  return new Uint8Array(await fs.readFile(path.join(__dirname, 'pdfjs', PDF_DATA[kind], name)));
});
ipcMain.handle('paste', () => win.webContents.paste());
ipcMain.handle('screenshot', () => takeScreenshot(win));
ipcMain.handle('save', async (_e, p, name, text, dir, used) => {
  if (used && used.length) {
    // Better to fail loudly than to save a notebook with holes in it.
    const parts = used.map((id) => { const a = assets.get(id); if (!a) throw new Error('Missing file'); return `"${id}":{"type":"${a.type}","data":"${a.data}"}`; });
    text = `${text.slice(0, -1)},"assets":{${parts.join(',\n')}}}`;
  }
  if (!p) {
    dir = inLibrary(dir, true);
    await fs.mkdir(dir, { recursive: true });
    p = await freePath(dir, cleanName(name));
  }
  await fs.mkdir(path.dirname(checkPath(p)), { recursive: true });
  await atomicWrite(p, text);
  return p;
});
ipcMain.handle('rename', async (_e, p, name) => {
  name = cleanName(name);
  const folder = !isBook(p) || (await fs.stat(p)).isDirectory();
  if (folder) p = inLibrary(p); else checkPath(p);
  const now = folder ? path.basename(p) : bookName(p);
  if (now === name) return p;
  const target = path.join(path.dirname(p), name + (folder ? '' : EXT));
  // Changing only capitals must not count as a clash with itself.
  const to = now.toLowerCase() === name.toLowerCase() ? target : folder ? await freeFolder(path.dirname(p), name) : await freePath(path.dirname(p), name);
  await fs.rename(p, to);
  return to;
});
ipcMain.handle('trash', (_e, p) => shell.trashItem(inLibrary(p)));
ipcMain.handle('reveal', async (_e, p) => {
  if (p) return shell.showItemInFolder(isBook(p) ? checkPath(p) : inLibrary(p, true));
  await fs.mkdir(DIR, { recursive: true });
  await shell.openPath(DIR);
});
ipcMain.handle('openDialog', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Inkpad Notebook', extensions: ['inkpad'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('export', async (_e, ext, name, bytes) => {
  if (ext !== 'png' && ext !== 'pdf') throw new Error('Unknown export type');
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('downloads'), `${cleanName(name)}.${ext}`),
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (r.canceled) return null;
  await fs.writeFile(r.filePath, Buffer.from(bytes));
  return path.basename(r.filePath);
});
ipcMain.handle('copyImage', (_e, bytes) => clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(bytes))));
ipcMain.handle('fullscreen', () => win.setFullScreen(!win.isFullScreen()));
ipcMain.handle('title', (_e, t) => win.setTitle(String(t)));
ipcMain.handle('ready', () => { const p = pendingOpen; pendingOpen = null; return p; });
ipcMain.on('flushed', (_e, ok) => finishClose(ok));

async function finishClose(ok) {
  if (!closing || !win) return;
  if (!ok) {
    const r = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Keep Inkpad open', 'Close without saving'], defaultId: 0, cancelId: 0,
      message: 'Your latest changes could not be saved.', detail: 'Check that the disk has space and that you can write to the Inkpad folder.',
    });
    if (r.response === 0) { closing = false; return; }
  }
  win.destroy();
}

const send = (cmd) => () => win && win.webContents.send('cmd', cmd);
// No accelerators on our own items: the page owns those keys because the user can rebind them.
function buildMenu() {
  const item = (label, cmd) => ({ label, click: send(cmd) });
  const sep = { type: 'separator' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ label: 'Inkpad', submenu: [{ role: 'about' }, sep, item('Keyboard Shortcuts…', 'shortcuts'), sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [item('New Notebook', 'newNotebook'), item('Open…', 'open'), sep, item('Add PDF or Image…', 'importFile'), item('Take Screenshot', 'screenshot'), sep, item('Export Page as PNG…', 'exportPng'), item('Export Notebook as PDF…', 'exportPdf'), sep, isMac ? { role: 'close' } : { role: 'quit' }] },
    { label: 'Edit', submenu: [item('Undo', 'undo'), item('Redo', 'redo'), sep, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, item('Select All', 'selectAll'), sep, item('Clear Page', 'clearPage')] },
    { label: 'View', submenu: [item('Zoom In', 'zoomIn'), item('Zoom Out', 'zoomOut'), item('Actual Size', 'zoomReset'), item('Fit Drawing', 'zoomFit'), sep, item('Show or Hide Toolbar', 'toggleBar'), item('Full Screen', 'fullscreen'), ...(isMac ? [] : [sep, item('Keyboard Shortcuts…', 'shortcuts')])] },
    ...(isMac ? [{ role: 'windowMenu' }] : []),
  ]));
}

function createWindow() {
  closing = false;
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 820, minHeight: 480, show: false,
    title: 'Inkpad', backgroundColor: '#ffffff', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.webContents.once('did-finish-load', () => win && win.webContents.setVisualZoomLevelLimits(1, 1));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('page-title-updated', (e) => e.preventDefault());
  win.on('enter-full-screen', () => win.webContents.send('cmd', 'fs-on'));
  win.on('leave-full-screen', () => win.webContents.send('cmd', 'fs-off'));
  win.on('close', (e) => {
    if (win.webContents.isCrashed()) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    win.webContents.send('flush');
  });
  win.on('closed', () => { win = null; });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'index.html'));
}

function openPath(p) {
  if (!p) return;
  if (win) { win.webContents.send('open-path', p); win.show(); }
  else { pendingOpen = p; if (app.isReady()) createWindow(); }
}
const argFile = (argv) => argv.slice(1).find((a) => a.toLowerCase().endsWith(EXT));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv, cwd) => {
    const f = argFile(argv);
    if (f) openPath(path.resolve(cwd, f));
    else if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.on('open-file', (e, p) => { e.preventDefault(); openPath(p); });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    const f = argFile(process.argv);
    if (f) pendingOpen = path.resolve(f);
    buildMenu();
    createWindow();
  });
}
