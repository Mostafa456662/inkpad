// Drives the real app with simulated pen input. `npm test` runs all groups;
// `electron test/e2e.js ink|edit|files|library|perf|shots` runs one.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inkpad-test-'));
const shots = process.env.SHOTS;
process.env.INKPAD_DIR = path.join(tmp, 'books');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.setPath('userData', path.join(tmp, 'data'));
require('../src/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let w, failed = 0, group = '';
const only = process.argv.find((a) => ['ink', 'edit', 'files', 'library', 'perf', 'shots'].includes(a));
const js = (c) => w.webContents.executeJavaScript(c);
const cdp = (m, p) => w.webContents.debugger.sendCommand(m, p);
const mouse = (type, x, y, o = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: 0.5, ...o });
async function stroke(pts, o = {}) {
  await mouse('mousePressed', pts[0][0], pts[0][1], { force: pts[0][2] ?? 0.5, ...o });
  for (const p of pts.slice(1)) await mouse('mouseMoved', p[0], p[1], { force: p[2] ?? 0.5, ...o });
  if (o.hold) await sleep(o.hold);
  const e = pts.at(-1);
  await mouse('mouseReleased', e[0], e[1], { ...o, force: 0 });
  await sleep(40);
}
const line = (x0, y0, x1, y1, n = 20, f = () => 0.5) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, f(i / n)]);
const wave = (x, y, len, amp, f) => Array.from({ length: 60 }, (_, i) => [x + (len * i) / 59, y + Math.sin(i / 5) * amp, f ? f(i / 59) : 0.5]);
const click = async (sel) => { const [x, y] = await js(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return[r.x+r.width/2,r.y+r.height/2]})()`); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(60); };
const MOD = process.platform === 'darwin' ? 4 : 2;
async function key(k, code, modifiers = 0, hold = 0) {
  const vk = k.length === 1 ? k.toUpperCase().charCodeAt(0) : { Enter: 13, Escape: 27, Backspace: 8 }[k];
  await cdp('Input.dispatchKeyEvent', { type: modifiers & 6 ? 'rawKeyDown' : 'keyDown', key: k, code, modifiers, windowsVirtualKeyCode: vk, text: modifiers & 6 || k.length > 1 ? undefined : k });
  if (hold) await sleep(hold);
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers, windowsVirtualKeyCode: vk });
  await sleep(50);
}
const shot = async (n) => { if (!shots) return; await sleep(150); fs.writeFileSync(path.join(shots, n + '.png'), (await w.webContents.capturePage()).toPNG()); };
const count = () => js('strokes().length');
async function test(name, f) { if (only && only !== group) return; try { await f(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).split('\n').slice(0, 3).join('\n     ')); } }
const clear = async () => { await js(`run('clearPage'), setTool('pen'), undefined`); await sleep(40); };

process.on('unhandledRejection', (e) => { console.log('FAIL ' + e.stack); app.exit(1); });
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  while (!(w = BrowserWindow.getAllWindows()[0])) await sleep(50);
  w.webContents.on('console-message', (e) => { if (e.level === 'error') { failed++; console.log('CONSOLE ' + e.message); } });
  if (w.webContents.isLoading()) await new Promise((r) => w.webContents.once('did-finish-load', r));
  w.webContents.debugger.attach('1.3');
  await sleep(600);
  await js(`restyle({paper:'grid'}), undefined`);

  group = 'ink';
  await test('pen pressure changes the line width', async () => {
    await stroke(wave(250, 250, 500, 40, (t) => 0.1 + 0.9 * t));
    const p = await js('strokes()[0].p');
    assert.equal(await count(), 1);
    assert(p[5] < 0.62 && p.at(-1) > 0.85, `widths ${p[5]} → ${p.at(-1)}`);
  });
  await test('undo and redo from the keyboard', async () => {
    await key('z', 'KeyZ', MOD); assert.equal(await count(), 0);
    await key('Z', 'KeyZ', MOD | 8); assert.equal(await count(), 1);
    await key('z', 'KeyZ', MOD); await key('y', 'KeyY', MOD); assert.equal(await count(), 1);
  });
  await test('E toggles the eraser; holding it borrows it', async () => {
    await key('e', 'KeyE'); assert.equal(await js('set.tool'), 'eraser');
    await key('e', 'KeyE'); assert.equal(await js('set.tool'), 'pen');
    await key('e', 'KeyE', 0, 600); assert.equal(await js('set.tool'), 'pen');
  });
  await test('partial eraser splits a line, and one undo restores it', async () => {
    await clear(); await stroke(line(300, 400, 700, 400));
    await js(`setTool('eraser')`); await stroke(line(500, 350, 500, 450));
    assert.equal(await count(), 2);
    const gap = await js(`(()=>{const a=strokes().map(s=>s.p);return a[1][0]-a[0].at(-3)})()`);
    assert(gap > 28 && gap < 40, 'gap ' + gap);
    await key('z', 'KeyZ', MOD); assert.equal(await count(), 1);
  });
  await test('whole-line eraser removes the stroke', async () => {
    await js(`set.eraseMode='whole',refresh()`); await stroke(line(500, 380, 500, 420));
    assert.equal(await count(), 0); await js(`set.eraseMode='part',refresh()`);
  });
  await test('pen eraser tip and side button erase without switching tool', async () => {
    for (const [b, bs] of [[5, 32], [2, 2]]) {
      await clear(); await stroke(line(300, 400, 700, 400));
      await js(`(()=>{const f=(t,x,y,b,bs)=>stage.dispatchEvent(new PointerEvent(t,{pointerId:1,pointerType:'pen',clientX:x,clientY:y,button:b,buttons:bs,pressure:.5,bubbles:true}));const c=stage.setPointerCapture;stage.setPointerCapture=()=>{};f('pointerdown',500,370,${b},${bs});f('pointermove',500,430,-1,${bs});f('pointerup',500,430,${b},0);stage.setPointerCapture=c})()`);
      assert.equal(await count(), 2); assert.equal(await js('set.tool'), 'pen');
    }
  });
  group = 'edit';
  await test('typed width applies, and typing never triggers shortcuts', async () => {
    await click('#width-num'); await sleep(50);
    await cdp('Input.insertText', { text: '12,5' }); await key('e', 'KeyE'); await key('Backspace', 'Backspace'); await key('Enter', 'Enter');
    assert.equal(await js('set.brush.pen.w'), 12.5); assert.equal(await js('set.tool'), 'pen');
    await key('[', 'BracketLeft'); assert.equal(await js('set.brush.pen.w'), 10.5);
    await js('setWidth(4)');
  });
  await test('Shift draws straight; holding still snaps straight', async () => {
    await clear(); await stroke(wave(300, 300, 300, 30), { modifiers: 8 });
    assert.equal(await js('strokes()[0].p.length'), 6);
    await stroke(line(300, 500, 700, 560).map((p, i) => [p[0], p[1] + (i % 2), p[2]]), { hold: 700 });
    assert.equal(await js('strokes()[1].p.length'), 6);
  });
  const oval = (cx, cy, a, b) => Array.from({ length: 50 }, (_, i) => { const t = (i / 49) * 6.2, w = 1 + 0.03 * Math.sin(i * 0.9); return [cx + a * w * Math.cos(t), cy + b * w * Math.sin(t)]; });
  const boxOf = () => js('Geo.bounds(strokes().at(-1).p, 0)');
  await test('a rough ellipse snaps, follows the pen in size and angle, and undoes to the drawing', async () => {
    await clear(); await stroke(oval(600, 400, 150, 80), { hold: 750 });
    assert.equal(await count(), 1); assert.equal(await js('strokes()[0].p.length'), 225);
    await key('z', 'KeyZ', MOD); assert.equal(await count(), 1); assert.notEqual(await js('strokes()[0].p.length'), 225);
    await key('z', 'KeyZ', MOD); assert.equal(await count(), 0);
    // Snap, then drag from the right edge to twice as far, straight below: 2x and a quarter turn.
    const pts = oval(600, 400, 150, 80), e = pts.at(-1);
    await mouse('mousePressed', ...pts[0]); for (const p of pts.slice(1)) await mouse('mouseMoved', ...p);
    await sleep(750); assert.equal(await js('gesture.snap && gesture.snap.kind'), 'ellipse');
    await mouse('mouseMoved', e[0] + 8, e[1]); for (const p of line(e[0] + 8, e[1], 600, 700, 12)) await mouse('mouseMoved', p[0], p[1]);
    await shot('snap'); await mouse('mouseReleased', 600, 700); await sleep(50);
    const b = await boxOf(), w = b[2] - b[0], h = b[3] - b[1];
    assert(h > w * 1.6 && h > 480, `size ${w.toFixed(0)} x ${h.toFixed(0)}`);
  });
  await test('without a pause, or with snapping off, drawings stay as drawn', async () => {
    await clear(); await stroke(oval(600, 400, 150, 80)); assert.notEqual(await js('strokes()[0].p.length'), 225);
    await js('set.snap=false'); await stroke(oval(600, 400, 150, 80), { hold: 750 }); assert.notEqual(await js('strokes()[1].p.length'), 225); await js('set.snap=true');
  });
  await test('select, move, recolour, duplicate, delete', async () => {
    await clear(); await stroke(line(400, 300, 500, 340)); await stroke(line(900, 300, 1000, 340));
    await js(`setTool('lasso')`);
    await stroke([[350, 250], [560, 250], [560, 400], [350, 400], [350, 260]]);
    assert.equal(await js('sel.size'), 1);
    await stroke(line(450, 320, 450, 420, 6));
    assert(Math.abs((await js('strokes()[0].p[1]')) - 400) < 3);
    await key('3', 'Digit3'); assert.equal(await js('strokes()[0].c'), '#2f63d8');
    await shot('select');
    await key('d', 'KeyD', MOD); assert.equal(await count(), 3);
    await key('Backspace', 'Backspace'); assert.equal(await count(), 2);
  });
  await test('ink adapts to the board, and undo leaves the board alone', async () => {
    await clear(); await stroke(line(300, 300, 700, 300));
    await key('d', 'KeyD'); assert.equal(await js('doc.dark'), true);
    const lit = await js(`(()=>{const d=ctx.ink.getImageData(500*dpr,300*dpr,1,1).data;return[...d]})()`).catch(() => null);
    assert(lit[0] > 200, 'ink pixel ' + lit);
    for (const c of ['#000000', '#101060', '#d6402f']) assert(await js(`(()=>{const m=inkFor('${c}','pen',true).match(/\\d+/g).map(Number);return contrast(m,rgb(BOARD.dark))>=4})()`), c);
    await key('z', 'KeyZ', MOD); assert.equal(await js('doc.dark'), true);
    await key('d', 'KeyD');
  });
  await test('shortcuts can be changed, conflicts are resolved, non-Latin layouts work', async () => {
    await key('/', 'Slash', MOD); assert(await js(`$('keys').open`));
    await js(`[...document.querySelectorAll('.key-row')].find(r=>r.firstChild.textContent==='Undo').querySelector('button').click()`);
    await key('q', 'KeyQ'); await shot('keys');
    await js(`$('keys').close()`);
    const n = await count(); await stroke(line(300, 600, 500, 600)); await key('q', 'KeyQ'); assert.equal(await count(), n);
    await js(`$('keys-reset').click()`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ث', code: 'KeyE', text: 'ث' }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ث', code: 'KeyE' });
    assert.equal(await js('set.tool'), 'eraser'); await js(`setTool('pen')`);
  });
  group = 'files';
  await test('pages, zoom and drawing at zoom', async () => {
    await key('n', 'KeyN'); assert.equal(await js('doc.pages.length'), 2); assert.equal(await count(), 0);
    await js('zoomAt(2, 0, 0)'); await stroke(line(400, 400, 600, 400));
    assert(Math.abs((await js('strokes()[0].p[0]')) - 200) < 1); await js('zoomAt(1,0,0)');
    await js(`run('deletePage')`); assert.equal(await js('doc.pages.length'), 1);
    await key('z', 'KeyZ', MOD); assert.equal(await js('doc.pages.length'), 2); assert.equal(await count(), 1);
  });
  await test('saves by itself and reopens identically', async () => {
    await js('save()'); const p = await js('file.path'); assert(fs.existsSync(p));
    const before = await js('serialise(doc).replace(/"id":"[^"]*"/g,"")');
    await js('newNotebook()'); assert.equal(await count(), 0);
    await js(`openPath(${JSON.stringify(p)})`);
    assert.equal(await js('serialise(doc).replace(/"id":"[^"]*"/g,"")'), before);
    fs.writeFileSync(path.join(process.env.INKPAD_DIR, 'bad.inkpad'), '{oops');
    assert.equal(await js(`openPath(${JSON.stringify(path.join(process.env.INKPAD_DIR, 'bad.inkpad'))})`), false);
    assert.equal(await js('file.path'), p);
  });
  await test('export produces valid files', async () => {
    const { dialog } = require('electron'); const out = path.join(tmp, 'o');
    dialog.showSaveDialog = async (_w, o) => ({ filePath: out + path.extname(o.defaultPath) });
    await js('exportPdf()'); await js('exportPng()');
    const pdf = fs.readFileSync(out + '.pdf'); assert(pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))); assert(pdf.includes('%%EOF'));
  });
  group = 'library';
  await test('folders: make, nest, drag in, move out, rename, search, delete', async () => {
    const B = process.env.INKPAD_DIR, has = (...p) => fs.existsSync(path.join(B, ...p));
    const type = async (t) => { await cdp('Input.insertText', { text: t }); await key('Enter', 'Enter'); await sleep(150); };
    const row = (n) => js(`(()=>{const r=[...document.querySelectorAll('.item')].find(r=>r.item.name===${JSON.stringify(n)}).getBoundingClientRect();return[r.x+90,r.y+r.height/2]})()`);
    const tap = async (n) => { const p = await row(n); await mouse('mousePressed', ...p); await mouse('mouseReleased', ...p); await sleep(150); };
    const drag = async (a, b) => { await mouse('mousePressed', ...a); for (const p of line(...a, ...b, 8)) await mouse('mouseMoved', p[0], p[1]); await shot('drag'); await mouse('mouseReleased', ...b); await sleep(250); };
    const menu = async (n, item) => { await js(`[...document.querySelectorAll('.item')].find(r=>r.item.name===${JSON.stringify(n)}).querySelector('.dots').click()`); await js(`[...document.querySelectorAll('#lib-menu button')].find(b=>b.textContent===${JSON.stringify(item)}).click()`); await sleep(150); };
    await stroke(line(300, 300, 500, 300)); await js('save()'); const book = await js('file.name');
    await click('#title'); await sleep(200);
    await click('#lib-folder'); await sleep(150); await type('Maths');
    await click('#lib-folder'); await sleep(150); await type('Physics');
    assert(has('Maths') && has('Physics'));
    await drag(await row('Physics'), await row('Maths')); assert(has('Maths', 'Physics') && !has('Physics'), 'folder nested');
    await drag(await row(book), await row('Maths')); assert(has('Maths', book + '.inkpad'), 'notebook moved');
    assert.equal(await js('file.path'), path.join(B, 'Maths', book + '.inkpad'));
    await tap('Maths'); await tap('Physics'); for (const n of ['Week 1', 'Day 2', 'Part 3']) { await click('#lib-folder'); await sleep(150); await type(n); await tap(n); }
    assert(has('Maths', 'Physics', 'Week 1', 'Day 2', 'Part 3')); await shot('deep');
    await click('#lib-new'); await sleep(250); assert.equal(await js(`$('lib').open`), false); assert.equal(await js('dirOf(file.path)'), path.join(B, 'Maths', 'Physics', 'Week 1', 'Day 2', 'Part 3'));
    await stroke(line(300, 500, 500, 500));
    await key('l', 'KeyL'); await sleep(300); await click('#crumbs button'); await sleep(150);
    await menu('Maths', 'Rename'); await type('Mathematics');
    assert(has('Mathematics', 'Physics') && !has('Maths')); assert((await js('file.path')).includes('Mathematics'), 'open notebook followed its folder');
    await stroke(line(1, 1, 2, 2)); // outside the dialog: closes it, never draws
    assert.equal(await js(`$('lib').open`), false); assert.equal(await count(), 1); await js('save()'); assert(!has('Maths'), 'old folder did not come back');
    await key('l', 'KeyL'); await sleep(300); await js(`showFolder(null)`); await sleep(150); await tap('Mathematics'); await shot('library');
    await menu(book, 'Move to folder'); await click('#crumbs button'); await sleep(150); await shot('moving'); await click('#move-here'); await sleep(250); assert(has(book + '.inkpad'), 'moved to the top');
    await js(`$('lib-find').value='part',find()`); await sleep(200); assert.equal(await js(`document.querySelectorAll('.item').length`), 1);
    await js(`showFolder(null)`); await sleep(150);
    await assert.rejects(js(`native.move(${JSON.stringify(path.join(B, 'Mathematics'))},${JSON.stringify(path.join(B, 'Mathematics', 'Physics'))})`));
    await assert.rejects(js(`native.trash(${JSON.stringify(B)})`)); await assert.rejects(js(`native.list('/')`)); await assert.rejects(js(`native.mkdir(${JSON.stringify(path.join(B, '..'))},'x')`));
    let trashed = null; require('electron').shell.trashItem = async (p) => { trashed = p; fs.renameSync(p, path.join(tmp, 'trashed')); };
    await menu('Mathematics', process.platform === 'darwin' ? 'Move to Trash' : 'Move to Recycle Bin'); await sleep(200);
    assert.equal(trashed, path.join(B, 'Mathematics')); assert.equal(await count(), 0);
    await js(`$('lib').close()`);
  });

  group = 'perf';
  await test('stays fast with 3000 strokes', async () => {
    await js(`commit(withStrokes(Array.from({length:3000},(_,k)=>({t:'pen',c:'auto',w:3,o:1,p:Array.from({length:40},(_,i)=>[60+(k%50)*24+i*.5,90+(k/50|0)*11+Math.sin(i/3+k)*5,.6]).flat()})))), redraw(), undefined`);
    await sleep(500);
    // Real frame times while moving the page, without reading pixels back.
    const [mean, worst, full] = await js(`(async()=>{const tick=()=>new Promise(requestAnimationFrame);await tick();const t=[];let a=performance.now();for(let i=0;i<60;i++){pan(-3,-2);await tick();const b=performance.now();t.push(b-a);a=b}
      redraw();await tick();a=performance.now();for(let i=0;i<10;i++){redraw();await tick()}return[t.reduce((x,y)=>x+y)/60,Math.max(...t),(performance.now()-a)/10]})()`);
    console.log(`     moving: ${mean.toFixed(1)} ms a frame (worst ${worst.toFixed(0)}), full repaint ${full.toFixed(1)} ms`);
    assert(mean < 20, 'mean ' + mean);
  });
  await test('moving the page leaves exactly what a full repaint would', async () => {
    const diff = await js(`(async()=>{const tick=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));for(const[x,y]of[[-31,17],[44,-60],[7.5,3.25],[-90,-9]]){pan(x,y);await tick()}
      const g=()=>ctx.ink.getImageData(0,0,ctx.ink.canvas.width,ctx.ink.canvas.height).data;const a=g();redraw();await tick();const b=g();let n=0;for(let i=3;i<a.length;i+=4)if(Math.abs(a[i]-b[i])>40)n++;return n/(a.length/4)})()`);
    assert(diff < 0.0005, 'share of differing pixels ' + diff);
  });

  if (shots && (!only || only === 'shots')) {
    await clear();
    const write = async () => {
      await js(`setTool('hl'),pickSlot(0)`); await stroke(line(300, 232, 620, 232, 12));
      await js(`setTool('pen'),pickSlot(0)`); await stroke(wave(300, 230, 320, 16, (t) => 0.3 + 0.6 * Math.abs(Math.sin(t * 9))));
      for (let i = 1; i < 6; i++) { await js(`pickSlot(${i})`); await stroke(wave(300, 270 + i * 55, 500, 14, (t) => 0.2 + 0.8 * t)); }
      await js('pickSlot(0)');
    };
    await write(); await shot('light'); await key('d', 'KeyD'); await shot('dark'); await click('#b-more'); await shot('more'); await key('Escape', 'Escape');
    require('electron').dialog.showSaveDialog = async () => ({ filePath: path.join(shots, 'export.pdf') }); await js('exportPdf()');
    await key('d', 'KeyD'); await click('#b-brush'); await shot('brush'); await key('Escape', 'Escape');
    await js(`setTool('pen')`); w.setSize(820, 520); await sleep(300); await shot('small');
    const r = await js(`(()=>{const b=$('bar').getBoundingClientRect();return[b.left,innerWidth-b.right]})()`); if (r[0] < 0 || r[1] < 0) { failed++; console.log('FAIL bar overflows a small window ' + r); }
    const u = await js(`(()=>{const r=$('b-undo').getBoundingClientRect();return[r.x+17,r.y+17]})()`); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: u[0], y: u[1] }); await sleep(700); await shot('tip');
  }
  console.log(failed ? `\n${failed} failed` : '\nAll passed');
  w.destroy(); app.exit(failed ? 1 : 0);
});
