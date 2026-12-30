'use strict';
// PDF pages and images under the ink. A picture on a page is
// { k: 'pdf' | 'img', a: file id, n: PDF page number, x, y, w, h, lock }.
// Files stay in the main process; only bitmaps of what is on screen live here.
const Pics = (() => {
  const LEVELS = [640, 1024, 1536, 2048, 3072, 4096, 5200], BUDGET = 90e6;
  let shots = new Map(), docs = new Map(), wanted = new Map(), stamp = 0, timer = 0, chain = Promise.resolve(), lib = null;
  const keyOf = (p) => (p.k === 'pdf' ? p.a + '#' + p.n : p.a);
  const levelFor = (px) => LEVELS.find((l) => l >= px * 0.95) || LEVELS.at(-1);

  class Data { // pdf.js asks for fonts and character maps here; nothing comes from the network
    fetch({ kind, filename }) { return native.pdfData(kind, filename); }
  }
  function library() {
    return (lib ||= import('./pdfjs/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerPort = new Worker('pdfjs/pdf.worker.min.mjs', { type: 'module' });
      return m;
    }));
  }
  async function openPdf(bytes) {
    const m = await library();
    return m.getDocument({ data: bytes, BinaryDataFactory: Data, cMapUrl: 'pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: 'pdfjs/fonts/', wasmUrl: 'pdfjs/wasm/', useWorkerFetch: false, verbosity: 0 }).promise;
  }
  function pdf(id) {
    if (!docs.has(id)) docs.set(id, native.asset(id).then((f) => openPdf(f.bytes)));
    return docs.get(id);
  }
  // Mostly paper-white, mostly black, or neither (a photo).
  function toneOf(source) {
    const n = 48, c = new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#fff'; c.fillRect(0, 0, n, n); c.drawImage(source, 0, 0, n, n);
    const d = c.getImageData(0, 0, n, n).data; let light = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) { const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; if (l > 215) light++; else if (l < 60) dark++; }
    const all = n * n;
    return light > all * 0.5 ? 'light' : dark > all * 0.6 ? 'dark' : null;
  }
  async function make(p, level) {
    if (p.k === 'img') {
      const f = await native.asset(p.a), bmp = await createImageBitmap(new Blob([f.bytes], { type: f.type }));
      return { bmp, px: Infinity, tone: toneOf(bmp) };
    }
    const page = await (await pdf(p.a)).getPage(p.n), one = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: level / Math.max(one.width, one.height) }), canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width)); canvas.height = Math.max(1, Math.round(viewport.height));
    await page.render({ canvas, viewport }).promise;
    page.cleanup();
    return { bmp: canvas, px: level, tone: toneOf(canvas) };
  }
  const sizeOf = (e) => (e.bmp ? e.bmp.width * e.bmp.height * (e.flip ? 2 : 1) : 0);
  function trim() {
    let total = 0; for (const e of shots.values()) total += sizeOf(e);
    for (const [k, e] of [...shots].sort((a, b) => a[1].used - b[1].used)) {
      if (total <= BUDGET || e.used >= stamp) break; // never drop what is on screen
      total -= sizeOf(e); shots.delete(k);
    }
  }
  // One at a time, so a long PDF never swamps the pen.
  function ensure(p, px) {
    const key = keyOf(p), level = levelFor(px), mine = shots;
    const job = chain.then(async () => {
      const have = mine.get(key);
      if (have && (have.bad || have.px >= level)) return have;
      let e;
      try { e = await make(p, level); } catch { e = have || { bad: true, px: 0 }; if (have) have.px = Infinity; }
      e.used = stamp; mine.set(key, e);
      if (mine === shots) trim();
      return e;
    });
    chain = job.catch(() => {});
    return job;
  }
  function want(p, px) {
    const key = keyOf(p), e = shots.get(key);
    if (e) e.used = stamp;
    if (!e || (!e.bad && e.px < levelFor(px))) { wanted.set(key, [p, px]); arm(); }
    return e;
  }
  function arm() { if (!timer) timer = setTimeout(pump, 60); }
  async function pump() {
    if (!wanted.size) { timer = 0; return; }
    if (gesture && gesture.kind === 'draw') { timer = setTimeout(pump, 200); return; }
    const [key, [p, px]] = wanted.entries().next().value;
    wanted.delete(key);
    await ensure(p, px);
    timer = 0; redrawPaper(); if (wanted.size) arm();
  }
  // White pages turn dark on the dark board (and the reverse), so ink stays readable on them.
  function look(e, dark) {
    if (!set.match || !e.tone || (e.tone === 'dark') === dark) return e.bmp;
    if (!e.flip) {
      const c = (e.flip = new OffscreenCanvas(e.bmp.width, e.bmp.height)).getContext('2d');
      c.filter = 'invert(1) hue-rotate(180deg)'; c.drawImage(e.bmp, 0, 0); c.filter = 'none';
      if (e.tone === 'light') { c.globalCompositeOperation = 'lighten'; c.fillStyle = BOARD.dark; c.fillRect(0, 0, c.canvas.width, c.canvas.height); }
    }
    return e.flip;
  }
  function paintOne(c, p, e, b, dark, s) {
    const [x0, y0, x1, y1] = b, w = x1 - x0, h = y1 - y0;
    if (e && e.bmp) { c.imageSmoothingQuality = 'high'; c.drawImage(look(e, dark), x0, y0, w, h); }
    else {
      c.fillStyle = dark ? '#262a30' : '#f4f6f8'; c.fillRect(x0, y0, w, h);
      if (e) { c.fillStyle = dark ? '#a5acb5' : '#656c75'; c.font = `${16 / s}px sans-serif`; c.textAlign = 'center'; c.fillText('This page could not be shown', (x0 + x1) / 2, (y0 + y1) / 2); }
    }
    if (p.lock && s) { c.strokeStyle = dark ? '#444a52' : '#d3d8de'; c.lineWidth = 1 / s; c.strokeRect(x0, y0, w, h); }
  }
  // Draws a page's pictures now with the best bitmap at hand, and asks for sharper ones.
  function draw(c, page, world, s, scale, dark, boxOf, near) {
    stamp++; wanted.clear();
    for (const p of page.pics || []) {
      const b = boxOf(p);
      if (!Geo.overlaps(b, world)) continue;
      paintOne(c, p, want(p, Math.max(b[2] - b[0], b[3] - b[1]) * scale), b, dark, s);
    }
    for (const q of near) for (const p of (q && q.pics) || []) if (p.lock && !shots.has(keyOf(p))) want(p, 1536);
  }
  async function drawFully(c, page, k, dark) {
    for (const p of page.pics || []) {
      const e = await ensure(p, Math.max(p.w, p.h) * k);
      if (e.bad) throw new Error('Picture missing');
      paintOne(c, p, e, [p.x, p.y, p.x + p.w, p.y + p.h], dark, 0);
    }
  }
  function clear() { for (const d of docs.values()) d.then((x) => x.loadingTask.destroy()).catch(() => {}); docs = new Map(); shots = new Map(); wanted.clear(); }

  /* ---------- reading files ---------- */
  function kindOf(b) {
    const s = String.fromCharCode(...b.subarray(0, 1024));
    if (s.includes('%PDF-')) return 'application/pdf';
    if (s.startsWith('\x89PNG')) return 'image/png';
    if (s.startsWith('\xff\xd8\xff')) return 'image/jpeg';
    if (s.startsWith('GIF8')) return 'image/gif';
    if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'image/webp';
    if (/^ftyp(hei|hev|mif1|msf1)/.test(s.slice(4, 12))) return 'image/heic';
    return null;
  }
  async function readImage(bytes, type) {
    if (type === 'image/heic') { bytes = await native.fromHeic(bytes); type = 'image/jpeg'; }
    let bmp = await createImageBitmap(new Blob([bytes], { type: type || '' }));
    const big = Math.max(bmp.width, bmp.height), k = Math.min(1, 4096 / big);
    if (k < 1 || !type) { // huge photos would only make the notebook slow
      const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k)), x = c.getContext('2d');
      x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, c.width, c.height);
      type = type === 'image/jpeg' ? type : 'image/png';
      bytes = new Uint8Array(await (await c.convertToBlob({ type, quality: 0.92 })).arrayBuffer());
      bmp = c;
    }
    return { k: 'img', a: await native.addAsset(type, bytes), w: bmp.width, h: bmp.height };
  }
  async function readPdf(bytes) {
    const id = await native.addAsset('application/pdf', bytes), d = await pdf(id).catch((e) => { docs.delete(id); throw e; }), out = [];
    for (let n = 1; n <= d.numPages; n++) {
      const v = (await d.getPage(n)).getViewport({ scale: 96 / 72 });
      out.push({ k: 'pdf', a: id, n, x: 0, y: 0, w: v.width, h: v.height, lock: true });
    }
    return out;
  }
  return { draw, drawFully, clear, kindOf, readImage, readPdf };
})();
