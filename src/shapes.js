// Turns a rough drawing into a clean shape. Returns {kind, p} or null when
// nothing fits well. `p` is a flat x, y, width-factor list like any stroke.
const Shapes = (() => {
  const G = typeof Geo !== 'undefined' ? Geo : require('./geometry.js');
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const rot = (q, a) => { const c = Math.cos(a), s = Math.sin(a); return q.map(([x, y]) => [x * c - y * s, x * s + y * c]); };
  const pathLen = (q) => q.reduce((l, p, i) => (i ? l + dist(p, q[i - 1]) : 0), 0);

  function resample(q, n) {
    const step = pathLen(q) / (n - 1), out = [q[0]];
    let need = step;
    for (let i = 1; i < q.length; i++) {
      let a = q[i - 1], d = dist(a, q[i]);
      while (d >= need && d > 0) {
        const t = need / d; a = [a[0] + (q[i][0] - a[0]) * t, a[1] + (q[i][1] - a[1]) * t];
        out.push(a); d -= need; need = step;
      }
      need -= d;
    }
    while (out.length < n) out.push(q[q.length - 1]);
    return out.slice(0, n);
  }
  const edgeError = (q, poly) => q.reduce((sum, [x, y]) => {
    let m = Infinity;
    for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; m = Math.min(m, G.segDist(x, y, a[0], a[1], b[0], b[1])); }
    return sum + m;
  }, 0) / q.length;

  // Corners get a close neighbour on each side, which keeps the curve
  // renderer from rounding them off.
  function polyline(v, w) {
    const out = [], e = 0.05;
    const toward = (a, b) => { const d = dist(a, b) || 1; return [a[0] + ((b[0] - a[0]) * e) / d, a[1] + ((b[1] - a[1]) * e) / d]; };
    v.forEach((c, i) => {
      if (i) out.push(...toward(c, v[i - 1]), w);
      out.push(...c, w);
      if (i < v.length - 1) out.push(...toward(c, v[i + 1]), w);
    });
    return out;
  }
  const closed = (v, w) => polyline([...v, v[0]], w);

  function ellipse(q) {
    // Area moments ignore uneven drawing speed.
    let A = 0, cx = 0, cy = 0, xx = 0, yy = 0, xy = 0;
    const o = q[0];
    for (let i = 0; i < q.length; i++) {
      const x0 = q[i][0] - o[0], y0 = q[i][1] - o[1], n = q[(i + 1) % q.length], x1 = n[0] - o[0], y1 = n[1] - o[1], k = x0 * y1 - x1 * y0;
      A += k / 2; cx += ((x0 + x1) * k) / 6; cy += ((y0 + y1) * k) / 6;
      xx += ((x0 * x0 + x0 * x1 + x1 * x1) * k) / 12; yy += ((y0 * y0 + y0 * y1 + y1 * y1) * k) / 12;
      xy += ((x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * k) / 24;
    }
    if (Math.abs(A) < 1) return null;
    cx /= A; cy /= A; xx = xx / A - cx * cx; yy = yy / A - cy * cy; xy = xy / A - cx * cy;
    const m = (xx + yy) / 2, d = Math.hypot((xx - yy) / 2, xy);
    if (m - d <= 0) return null;
    let a = 2 * Math.sqrt(m + d), b = 2 * Math.sqrt(m - d), t = Math.atan2(2 * xy, xx - yy) / 2;
    const c = [cx + o[0], cy + o[1]];
    if (b / a > 0.86) { a = b = Math.sqrt(a * b); t = 0; } else t = snapAngle(t, Math.PI / 2, 9);
    const at = (k) => { const [[x, y]] = rot([[a * Math.cos(k), b * Math.sin(k)]], t); return [c[0] + x, c[1] + y]; };
    const poly = Array.from({ length: 72 }, (_, i) => at((i * Math.PI) / 36));
    return { kind: a === b ? 'circle' : 'ellipse', err: edgeError(q, poly), out: (w) => Array.from({ length: 75 }, (_, i) => [...at((i * Math.PI) / 36), w]).flat() };
  }
  const snapAngle = (t, every, deg) => { const n = Math.round(t / every) * every; return Math.abs(t - n) < (deg * Math.PI) / 180 ? n : t; };

  function rectangle(q) {
    let best = null;
    for (let deg = 0; deg < 90; deg += 1) {
      const t = (deg * Math.PI) / 180, r = rot(q, -t), xs = r.map((p) => p[0]), ys = r.map((p) => p[1]);
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], area = (box[2] - box[0]) * (box[3] - box[1]);
      if (!best || area < best.area) best = { area, t };
    }
    let t = best.t > Math.PI / 4 ? best.t - Math.PI / 2 : best.t;
    t = snapAngle(t, Math.PI / 4, 9);
    const r = rot(q, -t), xs = r.map((p) => p[0]), ys = r.map((p) => p[1]);
    const lim = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], on = [[], [], [], []];
    for (const [x, y] of r) { const d = [x - lim[0], y - lim[1], lim[2] - x, lim[3] - y], i = d.indexOf(Math.min(...d)); on[i].push(i % 2 ? y : x); }
    let [x0, y0, x1, y1] = on.map((l, i) => (l.length ? l.reduce((a, b) => a + b) / l.length : lim[i]));
    const w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) return null;
    const square = Math.min(w, h) / Math.max(w, h) > 0.87;
    if (square) { const s = (w + h) / 4, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; [x0, y0, x1, y1] = [cx - s, cy - s, cx + s, cy + s]; }
    const v = rot([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], t);
    return { kind: square ? 'square' : 'rectangle', err: edgeError(q, v), out: (k) => closed(v, k) };
  }
  // Nearly level or upright sides become exactly so.
  function level(v) {
    v = v.map((p) => [...p]);
    for (let i = 0; i < v.length; i++) {
      const a = v[i], b = v[(i + 1) % v.length], dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
      if (dy < dx * 0.16) a[1] = b[1] = (a[1] + b[1]) / 2; else if (dx < dy * 0.16) a[0] = b[0] = (a[0] + b[0]) / 2;
    }
    return v;
  }
  const area2 = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
  function triangle(q) {
    let best = 0, v = null;
    for (let i = 0; i < q.length; i++) for (let j = i + 1; j < q.length; j++) for (let k = j + 1; k < q.length; k++) {
      const a = area2(q[i], q[j], q[k]); if (a > best) { best = a; v = [q[i], q[j], q[k]]; }
    }
    if (!v) return null;
    const l = level(v);
    return { kind: 'triangle', err: edgeError(q, v), out: (w) => closed(l, w) };
  }
  function diamond(q) {
    const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const v = [[cx, y0], [x1, cy], [cx, y1], [x0, cy]];
    return { kind: 'diamond', err: edgeError(q, v), out: (w) => closed(v, w) };
  }
  function arrow(q, w) {
    // The pen passes the tip two or three times; the shaft ends at the first.
    const far = Math.max(...q.map((p) => dist(p, q[0])));
    let t = q.findIndex((p) => dist(p, q[0]) > far * 0.93);
    while (t < q.length - 1 && dist(q[t + 1], q[0]) > dist(q[t], q[0])) t++;
    const tip = q[t], shaft = dist(q[0], tip), tail = q.slice(t);
    if (t < q.length * 0.35 || tail.length < 5) return null;
    if (q.slice(0, t).some((p) => G.segDist(...p, ...q[0], ...tip) > shaft * 0.08)) return null;
    const reach = Math.max(...tail.map((p) => dist(p, tip)));
    const ux = (tip[0] - q[0][0]) / shaft, uy = (tip[1] - q[0][1]) / shaft;
    const side = tail.map((p) => ((p[0] - tip[0]) * -uy + (p[1] - tip[1]) * ux) / shaft);
    // A head must show on both sides of the shaft; a hook or a tick does not count.
    if (reach > shaft * 0.6 || Math.max(...side) < 0.04 || Math.min(...side) > -0.04) return null;
    let a = snapAngle(Math.atan2(uy, ux), Math.PI / 2, 3);
    const end = [q[0][0] + Math.cos(a) * shaft, q[0][1] + Math.sin(a) * shaft], h = Math.min(reach, shaft * 0.35);
    const barb = (s) => [end[0] - Math.cos(a + s) * h, end[1] - Math.sin(a + s) * h];
    return { kind: 'arrow', p: polyline([q[0], end, barb(0.5), end, barb(-0.5)], w) };
  }

  function recognise(p) {
    const raw = [];
    let w = 0;
    for (let i = 0; i < p.length; i += 3) { raw.push([p[i], p[i + 1]]); w += p[i + 2]; }
    w /= raw.length;
    if (raw.length < 6) return null;
    let q = resample(raw, 64);
    const L = pathLen(q);
    // People overshoot or stop short when closing a shape: join at the nearest pass.
    let gap = Infinity, a = 0, b = 63;
    for (let i = 0; i < 8; i++) for (let j = 56; j < 64; j++) { const d = dist(q[i], q[j]) + (i + 63 - j) * L * 0.001; if (d < gap) { gap = d; a = i; b = j; } }
    if (gap > L * 0.11) return arrow(q, w);
    q = resample([...q.slice(a, b + 1), q[a]], 60).slice(0, -1);
    const xs = q.map((s) => s[0]), ys = q.map((s) => s[1]), size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const fits = [ellipse(q), rectangle(q), triangle(q), diamond(q)].filter(Boolean).sort((m, n) => m.err - n.err);
    const best = fits[0];
    // A spiral or scribble can hug an outline, but its line is far too long for it.
    const drawn = pathLen([...q, q[0]]), ideal = best && pathLen(best.out(1).reduce((v, n, i, o) => (i % 3 ? v : [...v, [n, o[i + 1]]]), []));
    if (!best || best.err > size * 0.04 || drawn > ideal * 1.25 || drawn < ideal * 0.8) return arrow(resample(raw, 64), w);
    return { kind: best.kind, p: best.out(w) };
  }
  return { recognise };
})();
if (typeof module !== 'undefined') module.exports = Shapes;
