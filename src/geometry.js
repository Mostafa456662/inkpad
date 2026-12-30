// Pure ink geometry. Points are flat arrays: x, y, width factor (0..1), repeated.
const Geo = (() => {
  // Catmull-Rom position on segment i (between points i and i+1).
  function curvePoint(p, i, t) {
    const n = p.length / 3;
    const a = Math.max(0, i - 1) * 3, b = i * 3, c = (i + 1) * 3, d = Math.min(n - 1, i + 2) * 3;
    const t2 = t * t, t3 = t2 * t;
    const f = (k) => 0.5 * (2 * p[b + k] + (p[c + k] - p[a + k]) * t + (2 * p[a + k] - 5 * p[b + k] + 4 * p[c + k] - p[d + k]) * t2 + (3 * p[b + k] - p[a + k] - 3 * p[c + k] + p[d + k]) * t3);
    return [f(0), f(1), p[b + 2] + (p[c + 2] - p[b + 2]) * t];
  }
  function denseSegment(out, p, i, step, max) {
    const b = i * 3, len = Math.hypot(p[b + 3] - p[b], p[b + 4] - p[b + 1]);
    const n = Math.min(max, Math.max(1, Math.ceil(len / step)));
    for (let k = 1; k < n; k++) out.push(...curvePoint(p, i, k / n));
    out.push(p[b + 3], p[b + 4], p[b + 5]);
  }
  function dense(p, step = 3, max = 24) {
    const out = [p[0], p[1], p[2]];
    for (let i = 0; i < p.length / 3 - 1; i++) denseSegment(out, p, i, step, max);
    return out;
  }
  const dot = (path, x, y, r) => { path.moveTo(x + r, y); path.arc(x, y, r, 0, Math.PI * 2); };

  // Appends a variable-width ribbon with round ends. Gentle curves become one
  // continuous outline; sharp turns start a new outline with a round joint.
  // Every piece winds the same way, so a non-zero fill is a clean union.
  function ribbon(path, d, w) {
    const X = [], Y = [], R = [], NX = [], NY = [], L = [];
    for (let i = 0; i < d.length; i += 3) {
      const n = X.length, r = Math.max(0.05, (d[i + 2] * w) / 2);
      if (n) {
        const dx = d[i] - X[n - 1], dy = d[i + 1] - Y[n - 1], len = Math.hypot(dx, dy);
        if (len < 0.01) { R[n - 1] = Math.max(R[n - 1], r); continue; }
        NX.push(-dy / len); NY.push(dx / len); L.push(len);
      }
      X.push(d[i]); Y.push(d[i + 1]); R.push(r);
    }
    const n = X.length;
    dot(path, X[0], Y[0], R[0]);
    if (n < 2) return;
    dot(path, X[n - 1], Y[n - 1], R[n - 1]);
    const outline = (a, b) => {
      const back = [];
      for (let i = a; i <= b; i++) {
        let nx = i === a ? NX[a] : NX[i - 1], ny = i === a ? NY[a] : NY[i - 1];
        if (i > a && i < b) {
          nx += NX[i]; ny += NY[i];
          const m = 2 / (nx * nx + ny * ny); // miter, tiny for gentle turns
          nx *= m; ny *= m;
        }
        nx *= R[i]; ny *= R[i];
        if (i === a) path.moveTo(X[i] - nx, Y[i] - ny); else path.lineTo(X[i] - nx, Y[i] - ny);
        back.push(X[i] + nx, Y[i] + ny);
      }
      for (let k = back.length - 2; k >= 0; k -= 2) path.lineTo(back[k], back[k + 1]);
      path.closePath();
    };
    let a = 0;
    for (let i = 1; i < n - 1; i++) {
      const c = NX[i - 1] * NX[i] + NY[i - 1] * NY[i];
      const half = Math.sqrt(Math.max(0, (1 - c) / (1 + c + 1e-9))); // tan(turn / 2)
      if (half > 0.25 || half * R[i] > 0.8 * Math.min(L[i - 1], L[i])) { outline(a, i); dot(path, X[i], Y[i], R[i]); a = i; }
    }
    outline(a, n - 1);
  }

  function bounds(p, w) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < a) a = p[i]; if (p[i] > c) c = p[i];
      if (p[i + 1] < b) b = p[i + 1]; if (p[i + 1] > d) d = p[i + 1];
    }
    // A spline may bulge slightly past its control points.
    const m = w / 2 + Math.max(c - a, d - b) * 0.08 + 1;
    return [a - m, b - m, c + m, d + m];
  }
  const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  const union = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  // Sweeps an eraser of radius r from a to b over dense points `d`.
  // Returns null if untouched, otherwise the pieces that survive.
  function erase(d, w, ax, ay, bx, by, r) {
    const pieces = [];
    let cur = [], hit = false;
    for (let i = 0; i < d.length; i += 3) {
      if (segDist(d[i], d[i + 1], ax, ay, bx, by) < r + (d[i + 2] * w) / 2) {
        hit = true;
        if (cur.length > 3) pieces.push(cur);
        cur = [];
      } else cur.push(d[i], d[i + 1], d[i + 2]);
    }
    if (!hit) return null;
    if (cur.length > 3) pieces.push(cur);
    return pieces;
  }
  function inside(poly, x, y) {
    let r = false;
    for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
      const yi = poly[i + 1], yj = poly[j + 1];
      if (yi > y !== yj > y && x < ((poly[j] - poly[i]) * (y - yi)) / (yj - yi) + poly[i]) r = !r;
    }
    return r;
  }
  function insideShare(poly, d) {
    let n = 0;
    for (let i = 0; i < d.length; i += 3) if (inside(poly, d[i], d[i + 1])) n++;
    return n / (d.length / 3);
  }
  function isNearlyStraight(p) {
    const e = p.length - 3, len = Math.hypot(p[e] - p[0], p[e + 1] - p[1]);
    if (!len) return false;
    for (let i = 0; i < p.length; i += 3) if (segDist(p[i], p[i + 1], p[0], p[1], p[e], p[e + 1]) > len * 0.07) return false;
    return true;
  }
  return { denseSegment, dense, ribbon, bounds, overlaps, union, segDist, erase, insideShare, isNearlyStraight };
})();
if (typeof module !== 'undefined') module.exports = Geo;
