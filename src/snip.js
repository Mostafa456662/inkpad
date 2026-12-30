'use strict';
const box = document.getElementById('box');
let from = null, rect = { x: 0, y: 0, w: 0, h: 0 };
const place = () => { box.style.left = rect.x + 'px'; box.style.top = rect.y + 'px'; box.style.width = rect.w + 'px'; box.style.height = rect.h + 'px'; };
place();
snip.image().then((b) => { document.getElementById('shot').src = URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })); });
const at = (e) => [Math.max(0, Math.min(innerWidth, e.clientX)), Math.max(0, Math.min(innerHeight, e.clientY))];
let id = null;
const drag = (e) => { const [x, y] = at(e); rect = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]) }; place(); };
addEventListener('pointerdown', (e) => { if (e.button !== 0) return snip.done(null); if (from) return; from = at(e); id = e.pointerId; document.body.setPointerCapture(id); document.getElementById('hint').hidden = true; });
addEventListener('pointermove', (e) => { if (from && e.pointerId === id) drag(e); });
// The crop ends exactly where the pen lifts, whatever moved in between.
addEventListener('pointerup', (e) => { if (!from || e.pointerId !== id) return; drag(e); from = null; snip.done(rect.w < 6 || rect.h < 6 ? { x: 0, y: 0, w: innerWidth, h: innerHeight } : rect); });
addEventListener('pointercancel', () => snip.done(null));
addEventListener('keydown', (e) => { if (e.key === 'Escape') snip.done(null); });
addEventListener('contextmenu', (e) => e.preventDefault());
