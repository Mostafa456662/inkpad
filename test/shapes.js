// Wobbly synthetic drawings must become the right shape; other marks must not.
const S = require('../src/shapes.js');
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const along = (v, n = 90) => { const seg = v.slice(1).map((b, i) => Math.hypot(b[0] - v[i][0], b[1] - v[i][1])), T = seg.reduce((a, b) => a + b); return Array.from({ length: n }, (_, k) => { let d = (T * k) / (n - 1), i = 0; while (i < seg.length - 1 && d > seg[i]) d -= seg[i++]; const t = d / seg[i]; return [v[i][0] + (v[i + 1][0] - v[i][0]) * t, v[i][1] + (v[i + 1][1] - v[i][1]) * t]; }); };
// Slow drift like a hand, plus a little jitter.
const rough = (q, amt) => { const f = [rnd() * 3, rnd() * 3, rnd() * 3, rnd() * 3]; return q.flatMap(([x, y], i) => { const t = (i / q.length) * 6.28; return [x + amt * (Math.sin(t * 2 + f[0]) + 0.5 * Math.sin(t * 5 + f[1])) + rnd() * 0.6, y + amt * (Math.sin(t * 2 + f[2]) + 0.5 * Math.sin(t * 5 + f[3])) + rnd() * 0.6, 0.7]; }); };
const turn = (v, a) => v.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
const ell = (a, b, t0 = 0.4, span = 6.28) => Array.from({ length: 90 }, (_, i) => { const t = t0 + (span * i) / 89; return [300 + a * Math.cos(t), 300 + b * Math.sin(t)]; });
const cases = [
  ['circle', () => ell(100, 100)], ['circle', () => ell(100, 102, 2, 6.7)], ['circle', () => ell(100, 100, 1, 5.8)],
  ['ellipse', () => ell(160, 90)], ['ellipse', () => turn(ell(170, 80), 0.6)],
  ['rectangle', () => along([[0, 0], [220, 0], [220, 120], [0, 120], [0, 4]])], ['rectangle', () => turn(along([[0, 0], [220, 0], [220, 110], [0, 110], [0, 0]]), 0.5)],
  ['square', () => along([[0, 0], [150, 0], [150, 150], [0, 150], [0, 0]])],
  ['triangle', () => along([[100, 0], [200, 170], [0, 170], [100, 0]])], ['triangle', () => along([[0, 0], [200, 150], [0, 150], [0, 0]])],
  ['diamond', () => along([[100, 0], [180, 130], [100, 260], [20, 130], [100, 0]])],
  ['arrow', () => along([[0, 0], [240, 10], [200, -22], [240, 10], [205, 44]])], ['arrow', () => along([[0, 0], [150, 150], [150, 100], [150, 150], [100, 148]])],
  [null, () => ell(100, 100, 0.8, 4.7)], [null, () => along([[0, 0], [60, 160], [120, 40], [180, 160], [240, 0]])],
  [null, () => Array.from({ length: 90 }, (_, i) => [300 + 60 * Math.sin(i / 14), 100 + i * 2.4])], [null, () => along([[0, 0], [60, 60], [220, -120]])],
  [null, () => Array.from({ length: 120 }, (_, i) => [300 + i * Math.cos(i / 9), 300 + i * Math.sin(i / 9)])],
];
let bad = 0;
for (const [want, make] of cases) {
  let hit = 0; const got = {};
  for (let k = 0; k < 40; k++) { const r = S.recognise(rough(make(), 2.5)), g = r ? r.kind : null; got[g] = (got[g] || 0) + 1; if (g === want) hit++; if (r && !r.p.every(Number.isFinite)) bad++; }
  if (hit < 37) bad++;
  console.log(hit < 37 ? 'FAIL' : 'ok  ', want, hit + '/40', hit < 40 ? JSON.stringify(got) : '');
}
process.exit(bad ? 1 : 0);
