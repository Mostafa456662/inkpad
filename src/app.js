'use strict';
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const uid = () => Math.random().toString(36).slice(2, 10);
const isMac = native.isMac;

/* ---------- settings ---------- */
const DEFAULTS = {
  tool: 'pen',
  brush: {
    pen: { w: 4, o: 100, smooth: 35, sens: 60, slot: 0 },
    hl: { w: 24, o: 45, smooth: 35, sens: 0, slot: 0 },
    eraser: { w: 28 },
  },
  colours: {
    pen: ['auto', '#d6402f', '#2f63d8', '#2a8a50', '#e0861c', '#8048c4'],
    hl: ['#ffe03d', '#7fe695', '#ff94bf', '#7fcbff', '#ffb45c', '#c9a4ff'],
  },
  eraseMode: 'part', side: 'erase', snap: true, keys: {}, last: null, page: {}, dark: false, paper: 'grid', match: true,
};
const stored = JSON.parse(localStorage.getItem('settings') || '{}');
const set = structuredClone(DEFAULTS);
for (const k in stored) {
  if (k === 'brush') for (const t in set.brush) Object.assign(set.brush[t], stored.brush[t]);
  else if (k in set) set[k] = stored[k];
}
const saveSettings = () => localStorage.setItem('settings', JSON.stringify(set));

/* ---------- document: immutable, so undo is just keeping old references ---------- */
const blankDoc = () => ({ v: 1, dark: set.dark, paper: set.paper, pages: [{ id: uid(), strokes: [] }] });
let doc = blankDoc(), cur = 0, undoStack = [], redoStack = [];
let file = { path: null, name: 'Untitled', dir: null }; // dir: where an unsaved notebook will go
let dirty = false, saveTimer = 0, savingNow = null, saveWait = 800;
const views = new Map(); // page id -> {x, y, s}
let sel = new Set();
const strokes = () => doc.pages[cur].strokes;
const view = () => {
  const id = doc.pages[cur].id;
  if (!views.has(id)) views.set(id, firstView(doc.pages[cur]));
  return views.get(id);
};
// A PDF page opens at reading size below the toolbar; slides fit the window.
function firstView(p) {
  const b = (p.pics || []).find((q) => q.lock);
  if (!b || !W) return { x: 0, y: 0, s: 1 };
  const top = 74, s = clamp(Math.min((W - 32) / b.w, Math.max(1, (H - top - 62) / b.h)), 0.1, 1.5);
  return { x: b.x + b.w / 2 - W / 2 / s, y: b.y - Math.max(top, (top + H - 62 - b.h * s) / 2) / s, s };
}
const pics = () => doc.pages[cur].pics || [];
const withPage = (o) => ({ ...doc, pages: doc.pages.map((p, i) => (i === cur ? { ...p, ...o } : p)) });
const withItems = (list) => withPage({ strokes: list.filter((o) => !o.k), pics: list.filter((o) => o.k) });
// Everything the Select tool can hold. PDF pages stay put.
const items = () => [...pics(), ...strokes()], loose = () => items().filter((o) => !o.lock);
const assetsOf = (d) => [...new Set(d.pages.flatMap((p) => (p.pics || []).map((q) => q.a)))];
const withStrokes = (s) => ({ ...doc, pages: doc.pages.map((p, i) => (i === cur ? { ...p, strokes: s } : p)) });

function pushUndo(d, c) { undoStack.push({ doc: d, cur: c }); if (undoStack.length > 400) undoStack.shift(); redoStack = []; }
function commit(next, page = cur) {
  pushUndo(doc, cur);
  doc = next; cur = page;
  changed();
}
function changed() { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(save, saveWait); refresh(); }
function timeTravel(from, to) {
  if (gesture || !from.length) return;
  to.push({ doc, cur });
  const was = from.pop();
  // Board colour and paper are view choices, so undo leaves them alone.
  doc = { ...was.doc, dark: doc.dark, paper: doc.paper }; cur = was.cur;
  sel = new Set();
  changed(); redraw();
}

const restyle = (o) => { doc = { ...doc, ...o }; if (gesture && gesture.base) gesture.base = { ...gesture.base, ...o }; changed(); redraw(); };

/* ---------- saving ---------- */
const strokeJson = new WeakMap(); // strokes never change, so each is serialised once
function serialise(d) {
  const one = (s) => {
    let j = strokeJson.get(s);
    if (!j) strokeJson.set(s, (j = JSON.stringify({ ...s, p: s.p.map((n) => Math.round(n * 100) / 100) })));
    return j;
  };
  const pic = (q) => JSON.stringify(q, (k, n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : n));
  // Version 2 marks notebooks with pictures, so Inkpad 1.0 refuses them instead of dropping the pictures.
  return `{"v":${d.pages.some((p) => (p.pics || []).length) ? 2 : 1},"dark":${!!d.dark},"paper":${JSON.stringify(d.paper)},"pages":[${d.pages.map((p) => `{"id":${JSON.stringify(p.id)},"strokes":[${p.strokes.map(one).join(',\n')}]${(p.pics || []).length ? `,"pics":[${p.pics.map(pic).join(',')}]` : ''}}`).join(',\n')}]}`;
}
function parse(text) {
  const d = JSON.parse(text);
  if (![1, 2].includes(d.v) || !Array.isArray(d.pages) || !d.pages.length) throw new Error('Unknown notebook format');
  const okStroke = (s) => s && (s.t === 'pen' || s.t === 'hl') && (s.c === 'auto' || /^#[0-9a-f]{6}$/i.test(s.c)) && s.w > 0 && s.o > 0 && Array.isArray(s.p) && s.p.length >= 3 && s.p.length % 3 === 0 && s.p.every(Number.isFinite);
  const okPic = (q) => q && (q.k === 'img' || (q.k === 'pdf' && Number.isInteger(q.n) && q.n > 0)) && /^[0-9a-f]{64}$/.test(q.a) && Number.isFinite(q.x) && Number.isFinite(q.y) && q.w > 0 && q.h > 0;
  return {
    v: 1, dark: !!d.dark, paper: ['blank', 'ruled', 'grid', 'dots'].includes(d.paper) ? d.paper : 'grid',
    pages: d.pages.map((p) => ({ id: uid(), strokes: (p.strokes || []).filter(okStroke).map(({ t, c, w, o, p }) => ({ t, c, w, o, p })), pics: (p.pics || []).filter(okPic).map(({ k, a, n, x, y, w, h, lock }) => ({ k, a, ...(k === 'pdf' ? { n } : {}), x, y, w, h, ...(lock ? { lock: true } : {}) })) })),
  };
}
async function save() {
  clearTimeout(saveTimer);
  if (savingNow) { await savingNow; }
  if (!dirty) return true;
  dirty = false;
  const target = file, began = performance.now();
  savingNow = native.save(target.path, target.name, serialise(doc), target.dir, assetsOf(doc)).then((p) => {
    saveWait = clamp((performance.now() - began) * 10, 800, 5000); // notebooks with big PDFs save less often
    const isNew = !target.path;
    target.path = p;
    if (isNew) { target.name = baseName(p); showTitle(); }
    if (target === file) { set.last = p; saveSettings(); }
    return true;
  }, () => {
    dirty = true;
    toast('Could not save. Check disk space; Inkpad will try again.');
    clearTimeout(saveTimer); saveTimer = setTimeout(save, 5000);
    return false;
  });
  const ok = await savingNow;
  savingNow = null;
  return ok;
}
const baseName = (p) => p.split(/[\\/]/).pop().replace(/\.inkpad$/i, '');
function adopt(d, f) {
  doc = d; file = f; cur = clamp(set.page[f.path] || 0, 0, d.pages.length - 1); undoStack = []; redoStack = []; sel = new Set(); views.clear(); Pics.clear(); dirty = false;
  set.last = f.path; saveSettings();
  showTitle(); closePops(); refresh(); redraw();
}
async function openPath(p) {
  if (gesture || !(await save())) return;
  try { adopt(parse(await native.load(p, (clip || []).filter((o) => o.k).map((o) => o.a))), { path: p, name: baseName(p) }); }
  catch { toast(`Could not open “${baseName(p)}”. The file is missing or damaged.`); return false; }
  return true;
}
const dirOf = (p) => (p ? p.replace(/[\\/][^\\/]*$/, '') : null);
async function newNotebook(dir = file.path ? dirOf(file.path) : file.dir) {
  if (gesture || !(await save())) return;
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  adopt(blankDoc(), { path: null, dir, name: `Notes ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}` });
  return true;
}
function showTitle() { $('title').textContent = file.name; native.title(file.name); }

/* ---------- colour: ink adapts so it always stands out from the board ---------- */
const BOARD = { light: '#ffffff', dark: '#1c1f24' };
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const inkCache = new Map();
function inkFor(c, type, dark) {
  if (c === 'auto') return dark ? '#f1f2f4' : '#1b1e23';
  if (type === 'hl') return c;
  const k = c + dark;
  if (!inkCache.has(k)) {
    const base = rgb(c), bg = rgb(dark ? BOARD.dark : BOARD.light), to = dark ? 255 : 0;
    let out = base;
    for (let t = 0.05; contrast(out, bg) < (dark ? 4 : 2.2) && t <= 1; t += 0.05) out = base.map((v) => Math.round(v + (to - v) * t));
    inkCache.set(k, `rgb(${out})`);
  }
  return inkCache.get(k);
}

/* ---------- rendering ---------- */
const ctx = {};
for (const n of ['paper', 'hl', 'ink', 'live']) ctx[n] = $('c-' + n).getContext('2d');
const shapeCache = new WeakMap(), eraseCache = new WeakMap();
function shape(s) {
  let c = shapeCache.get(s);
  if (!c) {
    const path = new Path2D();
    Geo.ribbon(path, Geo.dense(s.p), s.w);
    shapeCache.set(s, (c = { path, box: Geo.bounds(s.p, s.w) }));
  }
  return c;
}
let W = 0, H = 0, dpr = 1, needPaper = true, needInk = null, needLive = false, raf = 0;
const ALL = [-Infinity, -Infinity, Infinity, Infinity];
function schedule() { if (!raf) raf = requestAnimationFrame(frame); }
function redraw(box) { needInk = Geo.union(needInk, box || ALL); if (!box) needPaper = true; needLive = true; schedule(); }
function redrawPaper() { needPaper = true; schedule(); }
function redrawLive() { needLive = true; schedule(); }
function resize() {
  W = innerWidth; H = innerHeight; dpr = devicePixelRatio || 1;
  for (const c of Object.values(ctx)) { c.canvas.width = Math.round(W * dpr); c.canvas.height = Math.round(H * dpr); }
  redraw();
}
// Moving the page shifts the pixels already drawn and paints only the new edges.
let panX = 0, panY = 0, restX = 0, restY = 0;
function pan(dx, dy) {
  const v = view(), k = dpr * v.s;
  restX += dx * dpr; restY += dy * dpr;
  const ix = Math.round(restX), iy = Math.round(restY);
  restX -= ix; restY -= iy; panX += ix; panY += iy;
  v.x -= ix / k; v.y -= iy / k;
  needPaper = needLive = true; schedule();
}
const setView = (c, v, k = dpr) => c.setTransform(k * v.s, 0, 0, k * v.s, -v.x * v.s * k, -v.y * v.s * k);

function drawPaper(c, x0, y0, x1, y1, s, d) {
  c.fillStyle = d.dark ? BOARD.dark : BOARD.light;
  c.fillRect(x0, y0, x1 - x0, y1 - y0);
  if (d.paper === 'blank') return;
  let g = d.paper === 'ruled' ? 34 : 28;
  while (g * s < 11) g *= 2;
  c.fillStyle = c.strokeStyle = d.dark ? (d.paper === 'dots' ? '#4d535c' : '#2d3239') : d.paper === 'dots' ? '#bcc3cc' : '#e3e8ee';
  c.lineWidth = 1 / s;
  const sx = Math.ceil(x0 / g) * g, sy = Math.ceil(y0 / g) * g;
  c.beginPath();
  if (d.paper === 'dots') {
    const r = 1.15 / s;
    for (let y = sy; y <= y1; y += g) for (let x = sx; x <= x1; x += g) c.rect(x - r, y - r, 2 * r, 2 * r);
    c.fill();
    return;
  }
  for (let y = sy; y <= y1; y += g) { c.moveTo(x0, y); c.lineTo(x1, y); }
  if (d.paper === 'grid') for (let x = sx; x <= x1; x += g) { c.moveTo(x, y0); c.lineTo(x, y1); }
  c.stroke();
}
function paint(c, s, dark) {
  c.globalAlpha = s.t === 'hl' && dark ? s.o * 0.75 : s.o;
  c.fillStyle = inkFor(s.c, s.t, dark);
  c.fill(shape(s).path);
}
function frame() {
  raf = 0;
  const v = view();
  const world = [v.x, v.y, v.x + W / v.s, v.y + H / v.s];
  if (needPaper) { setView(ctx.paper, v); drawPaper(ctx.paper, ...world, v.s, doc); needPaper = false; Pics.draw(ctx.paper, doc.pages[cur], world, v.s, dpr * v.s, doc.dark, liveBox, [doc.pages[cur + 1], doc.pages[cur - 1]]); }
  const areas = [], px = panX, py = panY, k = dpr * v.s;
  panX = panY = 0;
  if ((px || py) && !(needInk && needInk[0] === -Infinity) && Math.abs(px) < W * dpr && Math.abs(py) < H * dpr) {
    for (const c of [ctx.hl, ctx.ink]) {
      c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'copy';
      c.drawImage(c.canvas, px, py); c.restore();
    }
    if (px) areas.push(px > 0 ? [world[0], world[1], world[0] + px / k, world[3]] : [world[2] + px / k, world[1], world[2], world[3]]);
    if (py) areas.push(py > 0 ? [world[0], world[1], world[2], world[1] + py / k] : [world[0], world[3] + py / k, world[2], world[3]]);
  } else if (px || py) needInk = ALL;
  if (needInk) areas.push(needInk);
  needInk = null;
  for (const a of areas) {
    const m = 2 / v.s;
    const box = [Math.max(world[0], a[0] - m), Math.max(world[1], a[1] - m), Math.min(world[2], a[2] + m), Math.min(world[3], a[3] + m)];
    if (box[0] < box[2] && box[1] < box[3]) {
      // Snap to device pixels so partial repaints leave no seams.
      const k = dpr * v.s, px = Math.floor((box[0] - v.x) * k), py = Math.floor((box[1] - v.y) * k);
      const pw = Math.ceil((box[2] - v.x) * k) - px, ph = Math.ceil((box[3] - v.y) * k) - py;
      for (const c of [ctx.hl, ctx.ink]) {
        c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
        c.beginPath(); c.rect(px, py, pw, ph); c.clip(); c.clearRect(px, py, pw, ph);
        setView(c, v);
      }
      const moving = gesture && gesture.kind === 'move';
      for (const s of strokes()) if (!(moving && sel.has(s)) && Geo.overlaps(shape(s).box, box)) paint(s.t === 'hl' ? ctx.hl : ctx.ink, s, doc.dark);
      ctx.hl.restore(); ctx.ink.restore();
    }
  }
  if (needLive) { needLive = false; drawLive(v); placeSelActions(v); }
}
const boxOf = (o) => (o.k ? [o.x, o.y, o.x + o.w, o.y + o.h] : shape(o).box);
// Where a picture is right now, including a move or resize in progress.
function liveBox(p) {
  const g = gesture, b = boxOf(p);
  if (!g || !sel.has(p)) return b;
  if (g.kind === 'move') return [b[0] + g.dx, b[1] + g.dy, b[2] + g.dx, b[3] + g.dy];
  if (g.kind === 'resize') return scaled(b, g);
  return b;
}
const scaled = (b, g) => b.map((n, i) => (i % 2 ? g.fy : g.fx) + (n - (i % 2 ? g.fy : g.fx)) * g.k);
const onePic = () => { const [o] = sel; return sel.size === 1 && o.k ? o : null; };
function drawLive(v) {
  const c = ctx.live;
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, c.canvas.width, c.canvas.height);
  setView(c, v); c.globalAlpha = 1;
  const g = gesture;
  c.canvas.style.zIndex = '';
  if (g && g.kind === 'draw') {
    const path = new Path2D(), s = g.stroke;
    let d = g.straight;
    if (!d) {
      // Reach to the pen itself, so smoothing never shows as lag.
      const P = [...s.p.slice(-9), g.rx, g.ry, g.fp], from = Math.min(3, s.p.length / 3) - (s.p.length / 3 - g.done);
      d = g.dense.slice();
      for (let i = from; i < P.length / 3 - 1; i++) Geo.denseSegment(d, P, i, 3, 24);
    }
    Geo.ribbon(path, d, s.w);
    paintPath(c, path, s);
  }
  if (g && g.kind === 'lasso') {
    c.beginPath();
    for (let i = 0; i < g.poly.length; i += 2) c.lineTo(g.poly[i], g.poly[i + 1]);
    c.closePath(); outline(c, v.s);
  }
  if (sel.size) {
    const dx = g && g.kind === 'move' ? g.dx : 0, dy = g && g.kind === 'move' ? g.dy : 0;
    c.translate(dx, dy);
    if (dx || dy || (g && g.kind === 'move')) for (const s of strokes()) if (sel.has(s)) paint(c, s, doc.dark); // pictures move beneath the ink
    c.globalAlpha = 1;
    const p = onePic(), b = p && g && g.kind === 'resize' ? liveBox(p) : selBox(), m = p ? 0 : 6 / v.s;
    c.beginPath(); c.roundRect(b[0] - m, b[1] - m, b[2] - b[0] + 2 * m, b[3] - b[1] + 2 * m, p ? 0 : 6 / v.s); outline(c, v.s);
    if (p) for (const x of [b[0], b[2]]) for (const y of [b[1], b[3]]) { c.beginPath(); c.arc(x, y, 6 / v.s, 0, 7); c.fillStyle = '#fff'; c.fill(); c.lineWidth = 2 / v.s; c.stroke(); }
  }
}
function placeSelActions(v) {
  const f = $('sel-float');
  f.hidden = !sel.size || !!gesture;
  if (f.hidden) return;
  const b = selBox(), w = f.offsetWidth, below = (b[3] - v.y) * v.s + 14, above = (b[1] - v.y) * v.s - 56;
  f.style.left = clamp(((b[0] + b[2]) / 2 - v.x) * v.s - w / 2, 8, W - w - 8) + 'px';
  f.style.top = clamp(below > H - 110 ? above : below, 70, H - 110) + 'px';
}
function paintPath(c, p, s) {
  c.globalAlpha = s.t === 'hl' && doc.dark ? s.o * 0.75 : s.o;
  c.fillStyle = inkFor(s.c, s.t, doc.dark); c.fill(p); c.globalAlpha = 1;
}
function outline(c, s) {
  c.fillStyle = 'rgb(70 130 240 / .07)'; c.fill();
  c.strokeStyle = doc.dark ? '#8ab4ff' : '#2f6fdb'; c.lineWidth = 1.5 / s; c.setLineDash([6 / s, 4 / s]); c.stroke(); c.setLineDash([]);
}
const selBox = () => [...sel].reduce((b, s) => Geo.union(b, boxOf(s)), null);

/* ---------- pen input ---------- */
let gesture = null, spaceDown = false, penSeen = false, prevTool = 'pen';
const stage = $('stage');
const toWorld = (e, v = view()) => [e.clientX / v.s + v.x, e.clientY / v.s + v.y];
function pressure(e, sens) {
  if (e.pointerType !== 'pen') return 1;
  return 1 - sens + sens * Math.pow(clamp(e.pressure, 0, 1), 0.7);
}
function intent(e) {
  if (e.button === 1 || spaceDown) return 'pan';
  if (e.pointerType === 'pen' && (e.button === 5 || e.buttons & 32)) return 'erase';
  if (e.button === 2 || e.buttons & 2) return set.side === 'none' ? null : set.side;
  if (e.button !== 0) return null;
  return { pen: 'draw', hl: 'draw', eraser: 'erase', lasso: 'lasso' }[set.tool];
}
stage.addEventListener('pointerdown', (e) => {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  closePops();
  if (e.pointerType === 'touch') return touchDown(e);
  if (gesture) return;
  if (e.pointerType === 'pen') penSeen = true;
  const kind = intent(e);
  if (!kind) return;
  stage.setPointerCapture(e.pointerId);
  document.body.classList.add('drawing');
  const [x, y] = toWorld(e);
  gesture = { id: e.pointerId, kind, x, y, sx: e.clientX, sy: e.clientY, barrel: e.button === 2 };
  if (heldTool) heldTool.used = true;
  ({ draw: startDraw, erase: startErase, pan: startPan, lasso: startLasso })[kind](e, x, y);
  updateCursor(e);
});
stage.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return touchMove(e);
  updateCursor(e);
  if (!gesture || gesture.id !== e.pointerId) return;
  const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  const evs = list.length ? list : [e];
  document.body.classList.toggle('under', !!barBox && e.clientY < barBox.bottom + 24 && e.clientX > barBox.left - 24 && e.clientX < barBox.right + 24);
  if (gesture.kind === 'draw') moveDraw(evs, e);
  else if (gesture.kind === 'erase') for (const q of evs) moveErase(q);
  else if (gesture.kind === 'pan') movePan(e);
  else if (gesture.kind === 'lasso') { for (const q of evs) gesture.poly.push(...toWorld(q)); redrawLive(); }
  else if (gesture.kind === 'move') { const [x, y] = toWorld(e); gesture.dx = x - gesture.x; gesture.dy = y - gesture.y; if (gesture.pics) redrawPaper(); redrawLive(); }
  else if (gesture.kind === 'resize') moveResize(e);
});
function endGesture(e, cancelled) {
  if (e.pointerType === 'touch') return touchUp(e);
  if (!gesture || gesture.id !== e.pointerId) return;
  const g = gesture;
  if (g.kind === 'draw') endDraw(e, cancelled);
  else if (g.kind === 'erase') { gesture = null; if (doc !== g.base) { const now = doc; doc = g.base; commit(now); } }
  else if (g.kind === 'lasso') endLasso(e);
  else if (g.kind === 'move') endMove(cancelled);
  else if (g.kind === 'resize') endResize(cancelled);
  gesture = null;
  document.body.classList.remove('drawing', 'under');
  redrawLive(); refresh(); updateCursor(e);
}
stage.addEventListener('pointerup', (e) => endGesture(e, false));
stage.addEventListener('pointercancel', (e) => endGesture(e, true));
addEventListener('contextmenu', (e) => e.preventDefault());

function startDraw(e, x, y) {
  clearSel();
  const b = set.brush[set.tool], c = set.colours[set.tool][b.slot];
  const p = pressure(e, b.sens / 100);
  Object.assign(gesture, {
    sens: b.sens / 100, k: 1 - (b.smooth / 100) * 0.88, fx: x, fy: y, fp: p, rx: x, ry: y,
    stroke: { t: set.tool, c, w: b.w, o: b.o / 100, p: [x, y, p] }, dense: [x, y, p], done: 0, straight: null,
  });
  restartHold();
  redrawLive();
}
function addPoint(g, x, y, p) {
  const P = g.stroke.p, n = P.length;
  if (Math.hypot(x - P[n - 3], y - P[n - 2]) * view().s < 0.6) { P[n - 1] = Math.max(P[n - 1], p); return; }
  P.push(x, y, p);
  // A segment is final once the point after it exists; older ink is never rebuilt.
  const settled = P.length / 3 - 2;
  for (; g.done < settled; g.done++) Geo.denseSegment(g.dense, P, g.done, 3, 24);
}
function moveDraw(evs, last) {
  const g = gesture;
  for (const e of evs) {
    const [x, y] = toWorld(e);
    if (Math.hypot(x - g.hx, y - g.hy) * view().s > 4) restartHold(x, y);
    g.rx = x; g.ry = y;
    g.fx += (x - g.fx) * g.k; g.fy += (y - g.fy) * g.k;
    g.fp += (pressure(e, g.sens) - g.fp) * 0.5;
    if (!g.held && !g.snap) addPoint(g, g.fx, g.fy, g.fp);
  }
  if (g.snap) g.straight = transformSnap(g, last.shiftKey);
  else if (last.shiftKey || g.held) g.straight = straightLine(g);
  else g.straight = null;
  redrawLive();
}
function straightLine(g) {
  const P = g.stroke.p, x0 = P[0], y0 = P[1];
  let x = g.rx, y = g.ry;
  const a = Math.abs(Math.atan2(y - y0, x - x0)) * 180 / Math.PI;
  if (a < 3 || a > 177) y = y0; else if (Math.abs(a - 90) < 3) x = x0;
  if (!g.avg || !g.held) { let t = 0; for (let i = 2; i < P.length; i += 3) t += P[i]; g.avg = t / (P.length / 3); }
  return [x0, y0, g.avg, x, y, g.avg];
}
// Draw a line and keep the pen still: it snaps straight.
function restartHold(x = gesture.x, y = gesture.y) {
  const g = gesture;
  g.hx = x; g.hy = y;
  clearTimeout(g.timer);
  g.timer = setTimeout(() => {
    if (gesture !== g || g.held || g.snap || !set.snap) return;
    const P = g.stroke.p;
    if (Math.hypot(g.rx - P[0], g.ry - P[1]) * view().s > 60 && Geo.isNearlyStraight(P)) { g.held = true; g.straight = straightLine(g); return redrawLive(); }
    snapShape(g);
  }, 550);
}
function snapShape(g) {
  const b = Geo.bounds(g.stroke.p, 0);
  if (Math.hypot(b[2] - b[0], b[3] - b[1]) * view().s < 36) return; // letters stay letters
  const found = Shapes.recognise([...g.stroke.p, g.rx, g.ry, g.fp]);
  if (!found) return;
  const f = Geo.bounds(found.p, 0);
  // Arrows turn about their tail; everything else about its centre.
  g.snap = { kind: found.kind, p: found.p, c: found.kind === 'arrow' ? [found.p[0], found.p[1]] : [(f[0] + f[2]) / 2, (f[1] + f[3]) / 2], at: [g.rx, g.ry], from: null };
  g.straight = found.p;
  redrawLive();
}
// With the pen still down: farther from the centre is bigger, around it turns.
function transformSnap(g, steps) {
  const s = g.snap, [cx, cy] = s.c, x = g.rx - cx, y = g.ry - cy;
  if (!s.from) {
    if (Math.hypot(g.rx - s.at[0], g.ry - s.at[1]) * view().s < 6 || Math.hypot(x, y) * view().s < 8) return g.straight; // ignore a resting hand
    s.from = [Math.hypot(x, y), Math.atan2(y, x)];
  }
  const k = Math.max(0.05, Math.hypot(x, y) / s.from[0]), step = steps ? Math.PI / 12 : Math.PI / 2;
  let a = Math.atan2(y, x) - s.from[1];
  const near = Math.round(a / step) * step;
  if (steps || Math.abs(a - near) < 0.07) a = near;
  const c = Math.cos(a) * k, n = Math.sin(a) * k;
  return s.p.map((v, i, p) => (i % 3 === 0 ? cx + (v - cx) * c - (p[i + 1] - cy) * n : i % 3 === 1 ? cy + (p[i - 1] - cx) * n + (v - cy) * c : v));
}
function endDraw(e, cancelled) {
  const g = gesture;
  clearTimeout(g.timer);
  if (!cancelled && !g.straight) { // catch up with the pen, which smoothing trails behind
    const P = g.stroke.p, n = P.length;
    if (Math.hypot(g.rx - P[n - 3], g.ry - P[n - 2]) * view().s > 0.6) addPoint(g, g.rx, g.ry, g.fp);
  }
  gesture = null;
  const s = { ...g.stroke, p: g.straight || g.stroke.p };
  const before = strokes();
  // Keep the hand-drawn version one undo away, in case the guess was wrong.
  if (g.held || g.snap) commit(withStrokes([...before, g.stroke]));
  commit(withStrokes([...before, s]));
  const { box } = shape(s);
  // New ink goes on top, so it can be added without repainting the page.
  if (!needInk && !panX && !panY) { const c = s.t === 'hl' ? ctx.hl : ctx.ink; setView(c, view()); paint(c, s, doc.dark); c.globalAlpha = 1; }
  else redraw(box);
}

function startErase(e) { clearSel(); gesture.base = doc; moveErase(e); }
function moveErase(e) {
  const g = gesture, [x, y] = toWorld(e), r = Math.max(set.brush.eraser.w / 2, 0.75);
  const sweep = [Math.min(x, g.x) - r, Math.min(y, g.y) - r, Math.max(x, g.x) + r, Math.max(y, g.y) + r];
  let out = null;
  const list = strokes();
  for (let i = 0; i < list.length; i++) {
    const s = list[i], { box } = shape(s);
    let pieces = null;
    if (Geo.overlaps(box, sweep)) {
      let d = eraseCache.get(s);
      if (!d) eraseCache.set(s, (d = Geo.dense(s.p, 1.5, 5000)));
      pieces = Geo.erase(d, s.w, g.x, g.y, x, y, r);
    }
    if (pieces && !out) out = list.slice(0, i);
    if (pieces) { redraw(box); if (set.eraseMode === 'part') for (const p of pieces) out.push({ ...s, p }); }
    else if (out) out.push(s);
  }
  if (out) doc = withStrokes(out);
  g.x = x; g.y = y;
}

function startPan() {}
function movePan(e) { pan(e.clientX - gesture.sx, e.clientY - gesture.sy); gesture.sx = e.clientX; gesture.sy = e.clientY; }

function startLasso(e, x, y) {
  const pic = onePic(), grab = pic && cornerAt(pic, x, y);
  if (grab) { Object.assign(gesture, { kind: 'resize', k: 1, ...grab }); return; }
  const b = sel.size && selBox(), m = 8 / view().s;
  if (b && x > b[0] - m && x < b[2] + m && y > b[1] - m && y < b[3] + m) { Object.assign(gesture, { kind: 'move', dx: 0, dy: 0, pics: [...sel].some((o) => o.k) }); redraw(b); return; }
  clearSel(); gesture.poly = [x, y];
}
// Pictures keep their proportions: a corner scales them about the opposite one.
function cornerAt(p, x, y) {
  const b = boxOf(p), r = 16 / view().s;
  for (const i of [0, 2]) for (const j of [1, 3]) if (Math.hypot(x - b[i], y - b[j]) < r) return { fx: b[2 - i], fy: b[4 - j], ux: b[i] - b[2 - i], uy: b[j] - b[4 - j] };
  return null;
}
function moveResize(e) {
  const g = gesture, [x, y] = toWorld(e), l = g.ux * g.ux + g.uy * g.uy;
  g.k = clamp(((x - g.fx) * g.ux + (y - g.fy) * g.uy) / l, 24 / view().s / Math.sqrt(l), 40);
  redrawPaper(); redrawLive();
}
function endResize(cancelled) {
  const g = gesture; gesture = null;
  if (!cancelled && g.k !== 1) mapSel((p) => { const b = scaled(boxOf(p), g); return { ...p, x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] }; });
  else redraw();
}
function endLasso(e) {
  const g = gesture, r = 6 / view().s, tap = Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 5 && g.poly.length < 24;
  const list = strokes();
  if (tap) {
    for (let i = list.length - 1; i >= 0; i--) if (Geo.overlaps(shape(list[i]).box, [g.x - r, g.y - r, g.x + r, g.y + r]) && Geo.erase(Geo.dense(list[i].p, 1.5, 5000), list[i].w, g.x, g.y, g.x, g.y, r)) { sel = new Set([list[i]]); return; }
    const p = pics().findLast((q) => !q.lock && Geo.overlaps(boxOf(q), [g.x, g.y, g.x, g.y]));
    if (p) sel = new Set([p]);
  } else sel = new Set(loose().filter((s) => Geo.insideShare(g.poly, s.k ? gridOf(s) : Geo.dense(s.p, 6, 50)) > 0.6));
}
const gridOf = (p) => Array.from({ length: 25 }, (_, i) => [p.x + p.w * (0.1 + 0.2 * (i % 5)), p.y + p.h * (0.1 + 0.2 * Math.floor(i / 5)), 1]).flat();
const shifted = (s, dx, dy) => (s.k ? { ...s, x: s.x + dx, y: s.y + dy } : { ...s, p: s.p.map((n, i) => (i % 3 === 0 ? n + dx : i % 3 === 1 ? n + dy : n)) });
function mapSel(f) { // replaces each selected stroke and keeps the result selected
  const next = new Set();
  const list = items().map((s) => { if (!sel.has(s)) return s; const n = f(s); next.add(n); return n; });
  sel = next; commit(withItems(list)); redraw();
}
function endMove(cancelled) { const { dx, dy } = gesture; gesture = null; if (!cancelled && (dx || dy)) mapSel((s) => shifted(s, dx, dy)); else redraw(); }
function clearSel() { if (sel.size) { sel = new Set(); redrawLive(); refresh(); } }
function deleteSel() { if (!sel.size) return; const s = items().filter((x) => !sel.has(x)); sel = new Set(); commit(withItems(s)); redraw(); }
function insert(list, off) { const n = list.map((s) => shifted(s, off, off)); sel = new Set(n); setTool('lasso', true); commit(withItems([...items(), ...n])); redraw(); }

/* touch: fingers move the page, they never leave marks */
const touches = new Map();
function touchDown(e) { stage.setPointerCapture(e.pointerId); touches.set(e.pointerId, [e.clientX, e.clientY]); }
function touchMove(e) {
  if (!touches.has(e.pointerId) || (gesture && gesture.kind !== 'pan')) return;
  const mid = () => { const t = [...touches.values()].slice(0, 2); return t.length < 2 ? [...t[0], 0] : [(t[0][0] + t[1][0]) / 2, (t[0][1] + t[1][1]) / 2, Math.hypot(t[0][0] - t[1][0], t[0][1] - t[1][1])]; };
  const a = mid(); touches.set(e.pointerId, [e.clientX, e.clientY]); const b = mid(), v = view();
  pan(b[0] - a[0], b[1] - a[1]);
  if (a[2] && b[2]) zoomAt(v.s * (b[2] / a[2]), b[0], b[1]);
}
function touchUp(e) { touches.delete(e.pointerId); }

function zoomAt(s, cx = W / 2, cy = H / 2) {
  const v = view(); s = clamp(s, 0.1, 12);
  v.x += cx / v.s - cx / s; v.y += cy / v.s - cy / s; v.s = s;
  redraw(); refresh(); updateCursor();
}
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (gesture) return;
  const v = view(), unit = e.deltaMode ? 16 : 1;
  if (e.ctrlKey || e.metaKey) return zoomAt(v.s * Math.exp(-clamp(e.deltaY * unit, -60, 60) * 0.01), e.clientX, e.clientY);
  const flip = e.shiftKey && !e.deltaX;
  pan(-(flip ? e.deltaY : e.deltaX) * unit, -(flip ? 0 : e.deltaY) * unit);
}, { passive: false });

/* cursor: shows the true size of the tip; the system draws it, so it never lags */
let lastPos = null, lastCursor = '';
function updateCursor(e) {
  if (e) lastPos = [e.clientX, e.clientY];
  const g = gesture, kind = g ? g.kind : spaceDown ? 'pan' : set.tool;
  let css, ring = 0;
  if (kind === 'pan') css = g ? 'grabbing' : 'grab';
  else if (kind === 'move') css = 'move';
  else if (kind === 'resize') css = g.ux * g.uy > 0 ? 'nwse-resize' : 'nesw-resize';
  else if (kind === 'lasso') css = 'crosshair';
  else {
    const erasing = kind === 'erase' || kind === 'eraser';
    const d = Math.max(erasing ? 8 : 5, set.brush[erasing ? 'eraser' : set.tool === 'hl' ? 'hl' : 'pen'].w * view().s);
    if (d > 118) { ring = d; css = 'crosshair'; }
    else {
      const n = Math.ceil(d) + 6, c = n / 2, h = Math.round(c);
      css = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}"><circle cx="${c}" cy="${c}" r="${d / 2 + 0.8}" fill="none" stroke="#fff" stroke-width="2.6"/><circle cx="${c}" cy="${c}" r="${d / 2 + 0.8}" fill="none" stroke="#333" stroke-width="1.2"/></svg>`)}") ${h} ${h}, crosshair`;
    }
  }
  if (css !== lastCursor) stage.style.cursor = lastCursor = css;
  $('ring').hidden = !ring;
  if (ring && lastPos) { $('ring').style.width = $('ring').style.height = ring + 'px'; $('ring').style.transform = `translate(${lastPos[0] - ring / 2}px,${lastPos[1] - ring / 2}px)`; }
}

/* ---------- actions and shortcuts ---------- */
const TOOLS = { pen: 'Pen', hl: 'Highlighter', eraser: 'Eraser', lasso: 'Select' };
function setTool(t, keepSel) {
  if (t === set.tool) return;
  if (!keepSel) clearSel();
  prevTool = set.tool; set.tool = t; saveSettings(); refresh(); updateCursor();
}
const stepWidth = (dir) => { const b = set.brush[set.tool]; if (b) setWidth(b.w + dir * (b.w < 2 ? 0.25 : b.w < 10 ? 1 : b.w < 40 ? 2 : 10)); };
function setWidth(w) { const b = set.brush[set.tool]; if (!b || !Number.isFinite(w)) return; b.w = clamp(Math.round(w * 100) / 100, 0.25, 500); saveSettings(); refresh(); updateCursor(); }
function pickSlot(i) {
  const t = set.tool === 'hl' ? 'hl' : 'pen';
  if (set.tool === 'lasso' && sel.size) return [...sel].some((s) => !s.k) && mapSel((s) => (s.k ? s : { ...s, c: set.colours[s.t][i] }));
  if (set.tool === 'eraser' || set.tool === 'lasso') setTool('pen');
  set.brush[t].slot = i; saveSettings(); refresh();
}
function goPage(i) { if (gesture || i < 0 || i >= doc.pages.length) return; sel = new Set(); cur = i; refresh(); redraw(); updateCursor(); }
function addPage() { if (gesture) return; sel = new Set(); commit({ ...doc, pages: [...doc.pages.slice(0, cur + 1), { id: uid(), strokes: [] }, ...doc.pages.slice(cur + 1)] }, cur + 1); redraw(); }
const contentBox = (p) => [...(p.pics || []), ...p.strokes].reduce((b, s) => Geo.union(b, boxOf(s)), null);
const ACTIONS = {
  undo: ['Undo', ['Mod+Z'], () => timeTravel(undoStack, redoStack)],
  redo: ['Redo', ['Mod+Shift+Z', 'Mod+Y'], () => timeTravel(redoStack, undoStack)],
  eraser: ['Eraser', ['E'], null], pen: ['Pen', ['P'], null], hl: ['Highlighter', ['H'], null], lasso: ['Select', ['S'], null],
  thinner: ['Thinner', ['['], () => stepWidth(-1)], thicker: ['Thicker', [']'], () => stepWidth(1)],
  eraseMode: ['Erase part or whole line', ['Shift+E'], () => { set.eraseMode = set.eraseMode === 'part' ? 'whole' : 'part'; saveSettings(); refresh(); toast(set.eraseMode === 'part' ? 'Eraser removes only what it touches' : 'Eraser removes whole lines'); }],
  darkBoard: ['Dark or light board', ['D'], () => { set.dark = !doc.dark; saveSettings(); restyle({ dark: set.dark }); }],
  fullscreen: ['Full screen', ['F', 'F11'], () => native.fullscreen()],
  toggleBar: ['Show or hide toolbar', ['T'], () => { const h = document.body.classList.toggle('nobar'); $('bar').hidden = h; $('bar-peek').hidden = !h; closePops(); measureBar(); }],
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => ['colour' + n, ['Colour ' + n, [String(n)], () => pickSlot(n - 1)]])),
  nextPage: ['Next page', ['PageDown', 'Right'], () => goPage(cur + 1)], prevPage: ['Previous page', ['PageUp', 'Left'], () => goPage(cur - 1)], addPage: ['Add page', ['N'], addPage],
  zoomIn: ['Zoom in', ['Mod+=', 'Mod++'], () => zoomAt(view().s * 1.25)], zoomOut: ['Zoom out', ['Mod+-'], () => zoomAt(view().s / 1.25)],
  zoomReset: ['Actual size', ['Mod+0'], () => zoomAt(1)],
  zoomFit: ['Fit drawing', ['Mod+9'], () => { const b = contentBox(doc.pages[cur]); if (!b) return; const s = clamp(Math.min((W - 80) / (b[2] - b[0]), (H - 180) / (b[3] - b[1])), 0.1, 4), v = view(); v.s = s; v.x = (b[0] + b[2]) / 2 - W / 2 / s; v.y = (b[1] + b[3]) / 2 - (H + 20) / 2 / s; redraw(); refresh(); }],
  selectAll: ['Select all', ['Mod+A'], () => { setTool('lasso'); sel = new Set(loose()); redrawLive(); refresh(); }],
  duplicate: ['Duplicate selection', ['Mod+D'], () => { if (sel.size) insert(items().filter((s) => sel.has(s)), 20 / view().s); }],
  deleteSel: ['Delete selection', ['Backspace', 'Delete'], deleteSel],
  clearPage: ['Clear page', ['Mod+Backspace', 'Mod+Delete'], () => { if (!loose().length) return; sel = new Set(); commit(withItems(pics().filter((p) => p.lock))); redraw(); toast(`Page cleared. ${label(keysOf('undo')[0])} brings it back.`); }],
  library: ['Notebooks and folders', ['L'], () => openLibrary()],
  newNotebook: ['New notebook', ['Mod+N'], () => newNotebook()], open: ['Open a file', ['Mod+O'], async () => { const p = await native.openDialog(); if (p) openPath(p); }],
  importFile: ['Add PDF or image', ['Mod+I'], async () => { const f = await native.importDialog().catch(() => null); if (f) addFiles(f); else toast('Could not read that file.'); }],
  screenshot: ['Take a screenshot', ['Mod+Shift+S'], () => snip()],
  exportPdf: ['Export as PDF', ['Mod+P'], () => exporting(exportPdf)], exportPng: ['Export page as image', ['Mod+E'], () => exporting(exportPng)],
  copyPage: ['Copy page as image', ['Mod+Shift+C'], () => exporting(async () => { await native.copyImage(await pageBytes(doc.pages[cur], 'image/png')); toast('Page copied. Paste it anywhere.'); })],
  shortcuts: ['Show shortcuts', ['Mod+/'], () => { closePops(); buildKeys(); if (!$('keys').open) $('keys').showModal(); }],
  deletePage: ['Delete page', [], () => {
    sel = new Set();
    const rest = doc.pages.filter((_, i) => i !== cur);
    commit({ ...doc, pages: rest.length ? rest : [{ id: uid(), strokes: [] }] }, clamp(cur, 0, Math.max(0, rest.length - 1)));
    redraw(); toast(`Page deleted. ${label(keysOf('undo')[0])} brings it back.`);
  }],
};
const keysOf = (a) => set.keys[a] || ACTIONS[a][1];
let heldTool = null;
function run(a) {
  if (gesture) return;
  if (a in TOOLS) setTool(a); else ACTIONS[a][2]();
}
function comboOf(e) {
  let k = e.key;
  if (['Shift', 'Control', 'Alt', 'Meta', 'Dead', 'CapsLock'].includes(k)) return null;
  // On non-Latin layouts, or with Option on a Mac, use the physical key.
  if ((k.length === 1 && k.charCodeAt(0) > 126) || e.altKey) { const m = /^(?:Key|Digit)(.)$/.exec(e.code); if (m) k = m[1]; else k = { BracketLeft: '[', BracketRight: ']', Slash: '/', Minus: '-', Equal: '=' }[e.code] || k; }
  if (k === ' ') k = 'Space';
  k = k.replace(/^Arrow/, '');
  const letter = /^[a-z]$/i.test(k);
  if (letter) k = k.toUpperCase();
  const mod = isMac ? e.metaKey : e.ctrlKey, other = isMac ? e.ctrlKey : e.metaKey;
  // Shift is already part of a symbol such as "+", so only record it for letters and named keys.
  return (mod ? 'Mod+' : '') + (other ? (isMac ? 'Ctrl+' : 'Win+') : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey && (letter || k.length > 1) ? 'Shift+' : '') + k;
}
const label = (c) => {
  if (!c) return 'None';
  const names = isMac ? { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Backspace: '⌫', Delete: '⌦' } : { Mod: 'Ctrl' };
  const parts = c.endsWith('++') ? [...c.slice(0, -2).split('+'), '+'] : c === '+' ? ['+'] : c.split('+');
  return parts.map((p) => names[p] || ({ Left: '←', Right: '→', Up: '↑', Down: '↓' })[p] || p).join(isMac ? '' : '+');
};
const actionFor = (c) => Object.keys(ACTIONS).find((a) => keysOf(a).includes(c));
let recording = null;
addEventListener('keydown', (e) => {
  if (recording) return record(e);
  if (document.querySelector('dialog[open]')) return;
  const typing = e.target.matches && e.target.matches('input:not([type=range],[type=color])');
  if (typing) { if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.target.select(); } return; }
  if (e.key === 'Escape') { closePops(); clearSel(); return; }
  if (e.key === ' ' && !(e.target.matches && e.target.matches('button:focus-visible'))) { e.preventDefault(); if (!spaceDown) { spaceDown = true; updateCursor(); } return; }
  if (e.target.type === 'range' && /^Arrow|^Page/.test(e.key)) return;
  const a = actionFor(comboOf(e));
  if (!a) return;
  e.preventDefault();
  if (a in TOOLS) { // tap switches tool; hold borrows it until the key is released
    if (e.repeat || heldTool || gesture) return;
    if (set.tool === a) { if (a === 'eraser') setTool(prevTool); return; }
    heldTool = { code: e.code, from: set.tool, prev: prevTool, at: performance.now(), used: false };
    setTool(a);
    return;
  }
  if (e.repeat && !['undo', 'redo', 'thinner', 'thicker', 'zoomIn', 'zoomOut', 'nextPage', 'prevPage'].includes(a)) return;
  run(a);
});
function releaseHeld() {
  const h = heldTool; heldTool = null;
  if (h && (h.used || performance.now() - h.at > 450)) { setTool(h.from); prevTool = h.prev; }
}
addEventListener('keyup', (e) => {
  if (e.key === ' ') { spaceDown = false; updateCursor(); }
  if (heldTool && heldTool.code === e.code) releaseHeld();
});
addEventListener('blur', () => { spaceDown = false; releaseHeld(); updateCursor(); });
let clip = null;
// The marker replaces whatever was on the clipboard, so paste always gives the newest thing copied.
function copySel(e) { clip = items().filter((s) => sel.has(s)); e.clipboardData.setData('application/x-inkpad', '1'); e.preventDefault(); }
addEventListener('copy', (e) => { if (!e.target.matches?.('input') && sel.size) { copySel(e); toast('Copied'); } });
addEventListener('cut', (e) => { if (!e.target.matches?.('input') && sel.size) { copySel(e); deleteSel(); } });
addEventListener('paste', (e) => {
  if (e.target.matches?.('input') || gesture || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if (clip && e.clipboardData.types.includes('application/x-inkpad')) return insert(clip, 20 / view().s);
  if (e.clipboardData.files.length) return addDropped(e.clipboardData.files);
  toast('Nothing to paste. Copy a screenshot, image or drawing first.');
});
$('b-paste').onclick = () => { closePops(); native.paste(); };

/* ---------- adding PDFs, images and screenshots ---------- */
async function addDropped(files, at) {
  // The list empties once the event ends, so take the files first.
  addFiles(await Promise.all([...files].map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))).catch(() => []), at);
}
let adding = false;
async function addFiles(files, at) {
  if (!files.length || adding) return;
  adding = true;
  const book = file, page = doc.pages[cur].id, images = [], sheets = []; let problem = '';
  try {
    for (const f of files) {
      if (files.length > 1 || f.bytes.length > 3e6) toast(`Adding “${f.name}”`);
      try {
        if (f.bytes.length > 200e6) { problem = `“${f.name}” is over 200 MB, which is too big for a notebook.`; continue; }
        const type = Pics.kindOf(f.bytes);
        if (type === 'application/pdf') sheets.push(...(await Pics.readPdf(f.bytes)));
        else images.push(await Pics.readImage(f.bytes, type));
      } catch (e) {
        problem = e && e.name === 'PasswordException' ? `“${f.name}” is locked with a password. Save a copy without one, then add that.` : `Could not read “${f.name}”. Use a PDF, PNG, JPEG, GIF or WebP file.`;
      }
    }
  } finally { adding = false; }
  while (gesture) await new Promise((r) => setTimeout(r, 100)); // never interrupt a stroke
  if (file !== book) return; // another notebook was opened meanwhile
  const here = doc.pages.findIndex((p) => p.id === page);
  if (here >= 0 && here !== cur) goPage(here);
  if (images.length) placeImages(images, at);
  if (sheets.length) placeSheets(sheets);
  if (problem) toast(problem);
  else if (sheets.length) toast(`Added ${sheets.length} page${sheets.length > 1 ? 's' : ''}. Write straight on ${sheets.length > 1 ? 'them' : 'it'}.`);
  else if (images.length) toast('Drag to move, or a corner to resize. Then pick the pen to draw on it.');
}
function placeImages(list, at) {
  const v = view(), [cx, cy] = at || [W / 2, (H + 20) / 2];
  const placed = list.map((p, i) => {
    const s = Math.min(1 / dpr, (W * 0.6) / p.w, ((H - 160) * 0.8) / p.h) / v.s, w = p.w * s, h = p.h * s, off = (i * 26) / v.s;
    return { k: 'img', a: p.a, x: v.x + cx / v.s - w / 2 + off, y: v.y + cy / v.s - h / 2 + off, w, h };
  });
  setTool('lasso', true); sel = new Set(placed);
  commit(withPage({ pics: [...pics(), ...placed] })); redraw();
}
// Each PDF page becomes a notebook page. An empty page is used up first.
function placeSheets(sheets) {
  sel = new Set();
  const empty = !items().length, pages = sheets.map((p) => ({ id: uid(), strokes: [], pics: [p] })), i = cur + (empty ? 0 : 1);
  if (set.tool === 'lasso') setTool('pen');
  commit({ ...doc, pages: [...doc.pages.slice(0, i), ...pages, ...doc.pages.slice(cur + 1)] }, i); redraw(); updateCursor();
}
async function snip() {
  const r = await native.screenshot().catch(() => 'failed');
  if (r === 'failed') toast('The screenshot did not work. Try again.');
  else if (r === 'denied') toast('To take screenshots, allow Inkpad in System Settings > Privacy & Security > Screen Recording, then reopen it.');
  else if (r) addFiles([{ name: 'Screenshot', bytes: r }]);
}
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files') && !document.querySelector('dialog[open]');
addEventListener('dragover', (e) => { e.preventDefault(); const ok = hasFiles(e); e.dataTransfer.dropEffect = ok ? 'copy' : 'none'; document.body.classList.toggle('dropping', ok); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('dropping'); if (hasFiles(e)) addDropped(e.dataTransfer.files, [e.clientX, e.clientY]); });

/* shortcut editor */
function buildKeys() {
  recording = null;
  $('keys-list').replaceChildren(...Object.keys(ACTIONS).map((a) => {
    const row = el('div', 'key-row'), name = el('span', '', ACTIONS[a][0]), keys = el('span');
    const list = keysOf(a);
    (list.length ? list : [null]).forEach((c, i) => {
      const b = el('button', '', label(c));
      b.setAttribute('aria-label', `${ACTIONS[a][0]}: ${label(c)}. Change`);
      b.onclick = () => { if (recording) recording.b.classList.remove('rec'), (recording.b.textContent = recording.old); recording = { a, i, b, old: label(c) }; b.classList.add('rec'); b.textContent = 'Press keys'; $('keys-msg').textContent = 'Press the new keys. Esc cancels, Backspace alone removes the shortcut.'; };
      keys.append(b);
    });
    row.append(name, keys);
    return row;
  }));
}
function record(e) {
  e.preventDefault(); e.stopPropagation();
  const { a, i } = recording, c = comboOf(e);
  if (e.key === 'Escape') { $('keys-msg').textContent = 'No change made.'; return buildKeys(); }
  if (!c) return;
  if (c === 'Space') { $('keys-msg').textContent = 'Space is reserved for moving the page. Try another key.'; return; }
  const mine = [...keysOf(a)];
  if (c === 'Backspace' && a !== 'deleteSel') { mine.splice(i, 1); $('keys-msg').textContent = `Shortcut removed from ${ACTIONS[a][0]}.`; }
  else {
    const taken = actionFor(c);
    if (taken && taken !== a) set.keys[taken] = keysOf(taken).filter((k) => k !== c);
    mine[i] = c;
    $('keys-msg').textContent = taken && taken !== a ? `${label(c)} now does ${ACTIONS[a][0]}. It was taken from ${ACTIONS[taken][0]}.` : `${label(c)} now does ${ACTIONS[a][0]}.`;
  }
  set.keys[a] = [...new Set(mine)];
  saveSettings(); buildKeys(); refresh();
}
$('keys-reset').onclick = () => { set.keys = {}; saveSettings(); buildKeys(); refresh(); $('keys-msg').textContent = 'Default shortcuts restored.'; };
$('keys-close').onclick = () => $('keys').close();
$('keys').addEventListener('close', () => { recording = null; });
$('keys').addEventListener('cancel', (e) => { if (recording) e.preventDefault(); });

/* ---------- export ---------- */
async function exporting(f) { try { await f(); } catch { toast('Export failed. Try again, or save to another folder.'); } }
async function renderPage(p, look = doc) {
  // An annotated PDF page keeps its own size unless ink runs past its edge.
  const m = (p.pics || []).some((q) => q.lock) ? 0 : 40, c = contentBox(p) || [0, 0, 794, 1123], b = [c[0] - m, c[1] - m, c[2] + m, c[3] + m];
  const w = b[2] - b[0], h = b[3] - b[1], k = Math.min(2.5, 7000 / Math.max(w, h));
  const x = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))).getContext('2d');
  setView(x, { x: b[0], y: b[1], s: k }, 1);
  drawPaper(x, ...b, k, look);
  await Pics.drawFully(x, p, k, look.dark);
  if (p.strokes.some((s) => s.t === 'hl')) { // highlight tints what is under it, exactly as on screen
    const hl = new OffscreenCanvas(x.canvas.width, x.canvas.height).getContext('2d');
    setView(hl, { x: b[0], y: b[1], s: k }, 1);
    for (const s of p.strokes) if (s.t === 'hl') paint(hl, s, look.dark);
    x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; if (!look.dark) x.globalCompositeOperation = 'multiply';
    x.drawImage(hl.canvas, 0, 0); x.restore();
  }
  for (const s of p.strokes) if (s.t === 'pen') paint(x, s, look.dark);
  return { canvas: x.canvas, w, h };
}
async function pageBytes(p, type) { return new Uint8Array(await (await (await renderPage(p)).canvas.convertToBlob({ type, quality: 0.93 })).arrayBuffer()); }
async function exportPng() { const n = await native.export('png', `${file.name} page ${cur + 1}`, await pageBytes(doc.pages[cur], 'image/png')); if (n) toast(`Exported ${n}`); }
async function exportPdf() {
  toast('Preparing PDF');
  const enc = new TextEncoder(), parts = [], offs = []; let pos = 0;
  const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); pos += b.length; };
  const obj = (n, f) => { offs[n] = pos; put(`${n} 0 obj\n`); f(); put('\nendobj\n'); };
  const N = doc.pages.length;
  put('%PDF-1.4\n');
  obj(1, () => put('<</Type/Catalog/Pages 2 0 R>>'));
  obj(2, () => put(`<</Type/Pages/Count ${N}/Kids[${doc.pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}]>>`));
  for (let i = 0; i < N; i++) {
    const { canvas, w, h } = await renderPage(doc.pages[i], { ...doc, dark: false }), n = 3 + i * 3;
    const jpg = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.93 })).arrayBuffer());
    const f = 0.75 * Math.min(1, 14400 / (Math.max(w, h) * 0.75)), pw = (w * f).toFixed(2), ph = (h * f).toFixed(2), body = `q ${pw} 0 0 ${ph} 0 0 cm /I Do Q`;
    obj(n, () => put(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pw} ${ph}]/Contents ${n + 1} 0 R/Resources<</XObject<</I ${n + 2} 0 R>>>>>>`));
    obj(n + 1, () => put(`<</Length ${body.length}>>stream\n${body}\nendstream`));
    obj(n + 2, () => { put(`<</Type/XObject/Subtype/Image/Width ${canvas.width}/Height ${canvas.height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>stream\n`); put(jpg); put('\nendstream'); });
  }
  const xref = pos;
  put(`xref\n0 ${offs.length}\n0000000000 65535 f \n${offs.slice(1).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size ${offs.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
  const all = new Uint8Array(pos); let at = 0;
  for (const b of parts) { all.set(b, at); at += b.length; }
  const n = await native.export('pdf', file.name, all);
  if (n) toast(`Exported ${n}`); else hideToast();
}

/* ---------- interface ---------- */
const el = (t, c = '', text) => { const e = document.createElement(t); if (c) e.className = c; if (text !== undefined) e.textContent = text; return e; };
const ICON = {
  pen: '<path d="M4 20l1.2-4.6L16.4 4.2a1.7 1.7 0 0 1 2.4 0l1 1a1.7 1.7 0 0 1 0 2.4L8.6 18.8 4 20zM14.4 6.2l3.4 3.4"/>',
  hl: '<path d="M9 11.5L15.5 4 20 8.5 12.5 15M9 11.5l3.5 3.5M9 11.5l-2 2.2 3.3 3.3 2.2-2M7.8 14.5L5 18h4l1.3-1M4 21h16"/>',
  eraser: '<path d="M8.5 19.5l-4-4a1.8 1.8 0 0 1 0-2.6l8.4-8.4a1.8 1.8 0 0 1 2.6 0l4 4a1.8 1.8 0 0 1 0 2.6l-8.4 8.4zM8.5 8.9l6.6 6.6M8.5 19.5H20"/>',
  lasso: '<path stroke-dasharray="3.2 2.6" d="M12 4c5 0 8.5 2.4 8.5 5.6S17 15.2 12 15.2 3.5 12.8 3.5 9.6 7 4 12 4z"/><path d="M7.5 14.5c-1.6.6-2 2.3-.8 3 1.3.8 1.5 2 .3 3"/>',
  undo: '<path d="M8 5L4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3"/>', redo: '<path d="M16 5l4 4-4 4M20 9H10a5.5 5.5 0 0 0 0 11h3"/>',
  moon: '<path d="M20 14.2A8.2 8.2 0 0 1 9.8 4 8.2 8.2 0 1 0 20 14.2z"/>',
  sun: '<circle cx="12" cy="12" r="3.8"/><path d="M12 3v1.8M12 19.2V21M3 12h1.8M19.2 12H21M5.6 5.6l1.3 1.3M17.1 17.1l1.3 1.3M18.4 5.6l-1.3 1.3M6.9 17.1l-1.3 1.3"/>',
  fs: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', fsx: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>', tune: '<path d="M4 8h9M18 8h2M4 16h2M11 16h9"/><circle cx="15.5" cy="8" r="2.3"/><circle cx="8.5" cy="16" r="2.3"/>',
  add: '<path d="M20 12.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h6M4.5 17l4.6-4.6 3.4 3.4 2.4-2.4 4.6 4.6M18 3v6M15 6h6"/>',
  left: '<path d="M14.5 6l-6 6 6 6"/>', right: '<path d="M9.5 6l6 6-6 6"/>', plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>', book: '<path d="M6.5 3.5h11a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1zM9 3.5v17"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/>',
};
const icon = (b, n) => { if (b.dataset.icon !== n) { b.dataset.icon = n; b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`; } };
for (const t in TOOLS) { const b = el('button'); b.id = 't-' + t; b.dataset.act = t; b.setAttribute('aria-label', TOOLS[t]); icon(b, t); $('tools').append(b); }
for (let i = 0; i < 6; i++) { const b = el('button', 'sw'); b.append(el('i')); b.onclick = () => { const s = set.brush[set.tool === 'hl' ? 'hl' : 'pen']; if (s.slot === i && set.tool !== 'lasso') togglePop('p-colour', b); else pickSlot(i); }; $('swatches').append(b); }
icon($('b-undo'), 'undo'); icon($('b-redo'), 'redo'); icon($('b-more'), 'more'); icon($('b-add'), 'add'); icon($('b-brush'), 'tune'); icon($('b-prev'), 'left'); icon($('b-zout'), 'minus'); icon($('b-zin'), 'plus'); icon($('keys-close'), 'x'); icon($('lib-close'), 'x'); icon($('b-fs'), 'fs');

/* Typed values: Enter or leaving the box applies, Esc reverts, arrows step. */
function numField(input, get, apply, step = 1) {
  const revert = () => { input.value = get(); };
  input.addEventListener('focus', () => setTimeout(() => input.select()));
  input.addEventListener('blur', () => { const n = parseFloat(input.value.replace(',', '.')); if (Number.isFinite(n) && String(n) !== String(get())) apply(n); revert(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    else if (e.key === 'Escape') { revert(); input.blur(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const n = parseFloat(input.value.replace(',', '.')); if (Number.isFinite(n)) { apply(n + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)); revert(); input.select(); } }
  });
}
const fill = (r) => r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min)) * 100 + '%');
const LO = Math.log(0.5), HI = Math.log(150); // the slider is logarithmic, so thin pens get fine control
const curBrush = () => set.brush[set.tool] || set.brush.pen;
$('width').oninput = (e) => { const w = Math.exp(LO + (e.target.value / 1000) * (HI - LO)); setWidth(w < 10 ? Math.round(w * 4) / 4 : Math.round(w)); };
numField($('width-num'), () => curBrush().w, setWidth);
numField($('page-num'), () => cur + 1, (n) => goPage(clamp(Math.round(n), 1, doc.pages.length) - 1));
numField($('zoom-num'), () => Math.round(view().s * 100), (n) => zoomAt(n / 100), 10);

function buildBrushPop() {
  const t = set.tool, b = set.brush[t];
  const rows = t === 'pen' ? [['o', 'Opacity', 5], ['smooth', 'Smoothing', 0], ['sens', 'Pressure sensitivity', 0]] : [['o', 'Opacity', 5], ['smooth', 'Smoothing', 0]];
  $('p-brush').replaceChildren(...rows.map(([k, name, min]) => {
    const row = el('div', 'setting'), lab = el('label', 'num'), n = el('input'), r = el('input');
    n.inputMode = 'decimal'; n.setAttribute('aria-label', name + ' percent'); n.value = b[k];
    r.type = 'range'; r.min = min; r.max = 100; r.value = b[k]; r.setAttribute('aria-label', name); fill(r);
    const apply = (v) => { b[k] = clamp(Math.round(v), min, 100); r.value = b[k]; fill(r); n.value = b[k]; saveSettings(); };
    r.oninput = () => apply(+r.value); numField(n, () => b[k], apply);
    lab.append(n, el('span', '', '%')); row.append(el('span', '', name), lab, r);
    return row;
  }));
}
const colourSlot = () => { const t = set.tool === 'hl' ? 'hl' : 'pen'; return [set.colours[t], set.brush[t].slot, t]; };
function setColour(h) { const [list, i] = colourSlot(); list[i] = h; saveSettings(); refresh(); }
const hexNow = () => { const [l, i] = colourSlot(); return l[i] === 'auto' ? (doc.dark ? '#f1f2f4' : '#1b1e23') : l[i]; };
$('col-pick').oninput = (e) => { setColour(e.target.value); $('col-hex').value = e.target.value; };
$('col-hex').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$('col-hex').addEventListener('blur', (e) => { const m = /^#?([0-9a-f]{6})$/i.exec(e.target.value.trim()); if (m && '#' + m[1].toLowerCase() !== hexNow()) setColour('#' + m[1].toLowerCase()); e.target.value = $('col-pick').value = hexNow(); });

let popOpen = null;
function closePops() { if (popOpen) { if ($(popOpen).contains(document.activeElement)) document.activeElement.blur(); $(popOpen).hidden = true; popOpen = null; } }
function togglePop(id, anchor) {
  if (popOpen === id) return closePops();
  closePops();
  if (id === 'p-brush') buildBrushPop();
  if (id === 'p-colour') { $('col-hex').value = $('col-pick').value = hexNow(); }
  const p = $(id); p.hidden = false; popOpen = id;
  { const a = anchor.getBoundingClientRect(); p.style.top = $('bar').getBoundingClientRect().bottom + 8 + 'px'; p.style.left = clamp(a.left + a.width / 2 - p.offsetWidth / 2, 8, W - p.offsetWidth - 8) + 'px'; }
}
$('b-brush').onclick = (e) => togglePop('p-brush', e.currentTarget);
$('b-more').onclick = (e) => togglePop('p-more', e.currentTarget);
$('b-add').onclick = (e) => togglePop('p-add', e.currentTarget);
$('title').onclick = () => run('library');
$('bar-peek').onclick = () => run('toggleBar');
$('b-dup').onclick = () => run('duplicate'); $('b-del').onclick = () => run('deleteSel');
$('b-prev').onclick = () => run('prevPage'); $('b-next').onclick = () => (cur === doc.pages.length - 1 ? addPage() : goPage(cur + 1));
$('b-zin').onclick = () => run('zoomIn'); $('b-zout').onclick = () => run('zoomOut');
for (const b of document.querySelectorAll('[data-act]')) b.onclick = () => { if (b.closest('.pop')) closePops(); run(b.dataset.act); };
for (const b of $('erase-mode').children) b.onclick = () => { set.eraseMode = b.dataset.mode; saveSettings(); refresh(); };
for (const b of $('paper-kind').children) b.onclick = () => { set.paper = b.dataset.k; saveSettings(); restyle({ paper: set.paper }); };
for (const b of $('snap-on').children) b.onclick = () => { set.snap = !!b.dataset.k; saveSettings(); refresh(); };
for (const b of $('match-on').children) b.onclick = () => { set.match = !!b.dataset.k; saveSettings(); refresh(); redraw(); };
for (const b of $('side-btn').children) b.onclick = () => { set.side = b.dataset.k; saveSettings(); refresh(); };
// Buttons and sliders must not keep keyboard focus, or shortcuts would go to them.
addEventListener('mousedown', (e) => { if (e.target.closest('button')) { e.preventDefault(); if (document.activeElement.matches('input')) document.activeElement.blur(); } });
addEventListener('change', (e) => { if (e.target.type === 'range') e.target.blur(); });

/* ---------- library: real folders on disk, nested as deep as you like ---------- */
const lib = { dir: null, root: null, moving: null, seq: 0 };
const samePath = (a, b) => !!a && !!b && a === b;
const within = (p, dir) => !!p && (p === dir || p.startsWith(dir + '/') || p.startsWith(dir + '\\'));
async function openLibrary() {
  if (!file.path) dirty = true; // the open notebook is always in the list
  await save();
  lib.moving = null; $('lib-find').value = '';
  if (!$('lib').open) $('lib').showModal();
  await showFolder(file.path ? dirOf(file.path) : file.dir).catch(() => showFolder(null));
}
async function showFolder(dir) {
  const n = ++lib.seq, r = await native.list(dir);
  if (n !== lib.seq) return; // a newer view was asked for
  lib.dir = r.dir; lib.root = r.root;
  $('lib-find').value = ''; $('lib-menu').hidden = true;
  const sep = r.root.includes('\\') ? '\\' : '/', parts = [];
  ['Notebooks', ...r.rel].forEach((name, i) => {
    const b = el('button', '', name), p = [r.root, ...r.rel.slice(0, i)].join(sep);
    b.dataset.drop = p; b.onclick = () => showFolder(p).catch(gone);
    if (i) parts.push(el('span', '', '›'));
    parts.push(b);
  });
  $('crumbs').replaceChildren(...parts);
  fillList(r, 'This folder is empty.\nMake a notebook or folder here, or drag one in.');
  $('lib-list').scrollTop = 0;
}
const gone = () => { toast('That folder is no longer there.'); showFolder(null); };
const refreshLib = () => ($('lib-find').value.trim() ? find() : showFolder(lib.dir).catch(gone));
async function find() {
  const q = $('lib-find').value.trim();
  if (!q) return showFolder(lib.dir).catch(gone);
  const n = ++lib.seq, r = await native.search(q);
  if (n === lib.seq) fillList(r, `Nothing is named “${q}”.`);
}
$('lib-find').oninput = find;
$('lib-find').addEventListener('keydown', (e) => { if (e.key === 'Escape' && e.target.value) { e.preventDefault(); e.target.value = ''; find(); } });
const svg = (n, c) => { const t = document.createElement('template'); t.innerHTML = `<svg class="${c || ''}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`; return t.content.firstChild; };
function fillList(r, empty) {
  const rows = [...r.folders.map((f) => itemRow(f, true)), ...r.books.map((b) => itemRow(b, false))];
  if (!rows.length) { const e = el('div', '', empty); e.id = 'lib-empty'; e.style.whiteSpace = 'pre-line'; rows.push(e); }
  $('lib-list').replaceChildren(...rows);
  const m = lib.moving;
  $('lib-foot').hidden = !!m; $('lib-moving').hidden = !m;
  if (m) { $('lib-moving').firstElementChild.textContent = `Moving “${m.name}”. Open the folder it should go in.`; $('move-here').disabled = samePath(dirOf(m.path), lib.dir) || (m.folder && within(lib.dir, m.path)); }
}
function itemRow(x, folder) {
  const row = el('div', 'item' + (folder ? ' folder' : '')), go = el('button', 'go'), dots = el('button', 'dots');
  row.item = { ...x, folder };
  go.append(svg(folder ? 'folder' : 'book', 'f'), el('b', '', x.name));
  if (samePath(x.path, file.path)) go.append(el('em', '', 'Open now'));
  go.append(el('small', '', x.where !== undefined ? x.where || 'Notebooks' : folder ? (x.items ? `${x.items} item${x.items > 1 ? 's' : ''}` : 'Empty') : new Date(x.mtime).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })));
  if (folder) row.dataset.drop = x.path;
  go.onclick = async () => {
    if (lib.dragged) return;
    if (folder) return showFolder(x.path).catch(gone);
    if (lib.moving) return;
    if (samePath(x.path, file.path) || (await openPath(x.path))) $('lib').close();
  };
  dots.setAttribute('aria-label', `Options for ${x.name}`); icon(dots, 'more');
  dots.onclick = (e) => { e.stopPropagation(); itemMenu(row, dots); };
  row.append(go, dots);
  row.addEventListener('pointerdown', (e) => startDrag(e, row));
  return row;
}
function itemMenu(row, at) {
  const m = $('lib-menu'), x = row.item, add = (t, f) => { const b = el('button', 'menu', t); b.onclick = () => { m.hidden = true; f(); }; return b; };
  m.replaceChildren(
    add('Rename', () => renameRow(row)),
    add('Move to folder', () => { lib.moving = x; refreshLib(); }),
    add(isMac ? 'Show in Finder' : 'Show in Explorer', () => native.reveal(x.path)),
    add(isMac ? 'Move to Trash' : 'Move to Recycle Bin', () => trashItem(x)));
  m.hidden = false;
  const r = at.getBoundingClientRect();
  m.style.left = r.right - m.offsetWidth + 'px'; m.style.top = Math.min(r.bottom + 4, H - m.offsetHeight - 8) + 'px';
}
$('lib').addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#lib-menu, .dots')) $('lib-menu').hidden = true;
  const r = $('lib').getBoundingClientRect();
  if (e.target === $('lib') && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) $('lib').close();
});
function renameRow(row) {
  const x = row.item, input = el('input'); let done = false;
  input.value = x.name; input.maxLength = 100; input.spellcheck = false; input.setAttribute('aria-label', 'New name');
  row.replaceChildren(input); input.focus(); input.select();
  const finish = async (keep) => {
    if (done) return; done = true;
    const name = input.value.trim();
    if (keep && name && name !== x.name) await relocate(x, () => native.rename(x.path, name), 'Could not rename it.');
    refreshLib();
  };
  input.onblur = () => finish(true);
  input.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.preventDefault(); finish(false); } };
}
// Runs a rename or move, then follows the open notebook to its new place.
async function relocate(x, work, problem) {
  await save();
  try {
    const to = await work(), fix = (p) => (within(p, x.path) ? to + p.slice(x.path.length) : p);
    file.path = fix(file.path); file.dir = fix(file.dir); lib.dir = fix(lib.dir); set.last = fix(set.last);
    set.page = Object.fromEntries(Object.entries(set.page).map(([k, v]) => [fix(k), v]));
    if (file.path) file.name = baseName(file.path);
    saveSettings(); showTitle();
    return true;
  } catch { toast(problem); return false; }
}
async function moveItem(x, dir, name) {
  if (samePath(dirOf(x.path), dir) || (x.folder && within(dir, x.path))) return;
  if (await relocate(x, () => native.move(x.path, dir), 'Could not move it.')) toast(`Moved “${x.name}” to ${name}`);
}
async function trashItem(x) {
  const hadOpen = within(file.path, x.path);
  if (!(await save())) return;
  try { await native.trash(x.path); } catch { return toast('Could not delete it.'); }
  toast(`“${x.name}” is in the ${isMac ? 'Trash' : 'Recycle Bin'}`);
  if (hadOpen) { file = { path: null, name: 'Untitled', dir: lib.dir }; dirty = false; await newNotebook(lib.dir); }
  refreshLib();
}
$('lib-close').onclick = () => $('lib').close();
$('lib-open').onclick = () => { $('lib').close(); run('open'); };
$('lib-reveal').onclick = () => native.reveal(lib.dir);
$('lib-new').onclick = async () => { if (await newNotebook(lib.dir)) { dirty = true; await save(); $('lib').close(); } };
$('lib-folder').onclick = async () => {
  try {
    const p = await native.mkdir(lib.dir, 'New folder');
    await showFolder(lib.dir);
    const row = [...document.querySelectorAll('.item')].find((r) => r.item.path === p);
    if (row) { row.scrollIntoView({ block: 'nearest' }); renameRow(row); }
  } catch { toast('Could not make a folder here.'); }
};
$('move-cancel').onclick = () => { lib.moving = null; refreshLib(); };
$('move-here').onclick = async () => { const m = lib.moving; lib.moving = null; await moveItem(m, lib.dir, `“${$('crumbs').lastElementChild.textContent}”`); refreshLib(); };

// Drag with pen or mouse onto a folder, or onto the path at the top.
function startDrag(e, row) {
  if (e.button !== 0 || lib.moving || e.target.closest('.dots, input')) return;
  lib.dragged = false;
  let ghost = null, over = null;
  const x = row.item, x0 = e.clientX, y0 = e.clientY;
  const aim = (t) => { if (t === over) return; if (over) over.classList.remove('drop'); over = t; if (t) t.classList.add('drop'); };
  const move = (m) => {
    if (m.pointerId !== e.pointerId) return;
    if (!ghost) {
      if (Math.hypot(m.clientX - x0, m.clientY - y0) < 7) return;
      ghost = el('div', 'panel', x.name); ghost.id = 'ghost'; $('lib').append(ghost);
      row.classList.add('lifted'); $('lib').classList.add('dragging'); lib.dragged = true;
    }
    ghost.style.transform = `translate(${m.clientX + 12}px,${m.clientY + 10}px)`;
    const box = $('lib-list').getBoundingClientRect();
    if (m.clientY < box.top + 26) $('lib-list').scrollTop -= 9; else if (m.clientY > box.bottom - 26) $('lib-list').scrollTop += 9;
    const t = document.elementFromPoint(m.clientX, m.clientY)?.closest('[data-drop]');
    aim(t && !samePath(t.dataset.drop, dirOf(x.path)) && !(x.folder && within(t.dataset.drop, x.path)) ? t : null);
  };
  const end = async (m) => {
    if (m.pointerId !== e.pointerId) return;
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    const target = m.type === 'pointerup' ? over : null;
    aim(null);
    if (!ghost) return;
    ghost.remove(); row.classList.remove('lifted'); $('lib').classList.remove('dragging');
    setTimeout(() => { lib.dragged = false; });
    if (target) { await moveItem(x, target.dataset.drop, `“${target.item ? target.item.name : target.textContent}”`); refreshLib(); }
  };
  addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
}
let toastTimer = 0;
const hideToast = () => { if ($('toast').matches(':popover-open')) $('toast').hidePopover(); };
// Hiding first puts it back on top of any open dialog.
function toast(t) { hideToast(); $('toast').textContent = t; $('toast').showPopover(); clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, 3200); }

let barBox = null;
const measureBar = () => { barBox = $('bar').hidden ? null : $('bar').getBoundingClientRect(); };
function refresh() {
  if (file.path && (set.page[file.path] || 0) !== cur) { set.page[file.path] = cur; saveSettings(); }
  const t = set.tool, b = curBrush();
  document.body.classList.toggle('dark', doc.dark);
  $('c-hl').style.mixBlendMode = doc.dark ? 'normal' : 'multiply';
  for (const k in TOOLS) { $('t-' + k).classList.toggle('on', k === t); $('t-' + k).setAttribute('aria-pressed', k === t); }
  const noWidth = t === 'lasso';
  $('width').disabled = $('width-num').disabled = noWidth; $('ctx-width').style.opacity = noWidth ? 0.35 : 1;
  $('b-brush').disabled = noWidth || t === 'eraser';
  $('width').value = clamp((Math.log(b.w) - LO) / (HI - LO), 0, 1) * 1000; fill($('width'));
  if (document.activeElement !== $('width-num')) $('width-num').value = b.w;
  if (document.activeElement !== $('zoom-num')) $('zoom-num').value = Math.round(view().s * 100);
  $('swatches').hidden = t === 'eraser' || (t === 'lasso' && ![...sel].some((s) => !s.k)); $('erase-mode').hidden = t !== 'eraser'; $('sel-hint').hidden = t !== 'lasso' || sel.size > 0;
  const kind = t === 'hl' ? 'hl' : 'pen';
  [...$('swatches').children].forEach((s, i) => {
    const c = set.colours[kind][i];
    s.firstChild.style.background = inkFor(c, kind, doc.dark);
    s.classList.toggle('on', t !== 'lasso' && set.brush[kind].slot === i);
    s.setAttribute('aria-label', `Colour ${i + 1}`);
    s.dataset.tip = s.classList.contains('on') ? 'Click again to change this colour' : `Colour ${i + 1}  ${label(keysOf('colour' + (i + 1))[0])}`;
  });
  for (const m of $('erase-mode').children) m.classList.toggle('on', m.dataset.mode === set.eraseMode);
  for (const m of $('paper-kind').children) m.classList.toggle('on', m.dataset.k === doc.paper);
  for (const m of $('snap-on').children) m.classList.toggle('on', !!m.dataset.k === set.snap);
  for (const m of $('match-on').children) m.classList.toggle('on', !!m.dataset.k === set.match);
  for (const m of $('side-btn').children) m.classList.toggle('on', m.dataset.k === set.side);
  $('b-undo').disabled = !undoStack.length; $('b-redo').disabled = !redoStack.length;
  icon($('b-dark'), doc.dark ? 'sun' : 'moon');
  const last = cur === doc.pages.length - 1;
  if (document.activeElement !== $('page-num')) $('page-num').value = cur + 1; $('page-n').textContent = `/ ${doc.pages.length}`; $('b-prev').disabled = cur === 0;
  icon($('b-next'), last ? 'plus' : 'right'); $('b-next').setAttribute('aria-label', last ? 'Add page' : 'Next page');
  $('b-paste').lastChild.textContent = isMac ? '⌘V' : 'Ctrl+V';
  for (const x of document.querySelectorAll('[data-act]')) {
    const a = x.dataset.act, k = keysOf(a)[0];
    if (x.classList.contains('menu')) { let q = x.querySelector('kbd'); if (!q) x.append((q = el('kbd'))); q.textContent = k ? label(k) : ''; }
    else x.dataset.tip = ACTIONS[a][0] + (k ? '  ' + label(k) : '');
  }
}

native.onCmd((c) => {
  if (c === 'fs-on' || c === 'fs-off') return icon($('b-fs'), c === 'fs-on' ? 'fsx' : 'fs');
  if (c === 'selectAll' && document.activeElement.matches('input')) return document.activeElement.select();
  if (c in ACTIONS && !document.querySelector('dialog[open]')) run(c);
});
native.onOpenPath(openPath);
native.onFlush(async () => { if (document.activeElement.matches('input')) document.activeElement.blur(); return save(); });
addEventListener('resize', () => { resize(); measureBar(); closePops(); });
new ResizeObserver(measureBar).observe($('bar'));

(async () => {
  showTitle(); refresh(); resize(); updateCursor(); measureBar();
  const asked = await native.ready();
  if (asked && (await openPath(asked))) return;
  const { books } = await native.search('').catch(() => ({ books: [] }));
  const last = books.find((b) => b.path === set.last) || books[0];
  if (!last || !(await openPath(last.path))) await newNotebook();
})();
