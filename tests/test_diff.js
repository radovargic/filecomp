// node tests/test_diff.js – overenie diff jadra
const D = require('../js/diff.js');
const assert = require('assert');
let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };

// 1. diffIds: výstup musí presne poskladať obe postupnosti a rovnaké páry musia sedieť
function lcsLen(a, b) {
  const W = b.length + 1, T = new Int32Array((a.length + 1) * W);
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    T[i * W + j] = a[i - 1] === b[j - 1] ? T[(i - 1) * W + j - 1] + 1 : Math.max(T[(i - 1) * W + j], T[i * W + j - 1]);
  return T[a.length * W + b.length];
}
for (let t = 0; t < 400; t++) {
  const a = Int32Array.from({ length: rnd(40) }, () => rnd(6));
  const b = Int32Array.from({ length: rnd(40) }, () => rnd(6));
  const ops = D.diffIds(a, b);
  let ia = 0, ib = 0, eq = 0;
  for (let q = 0; q < ops.length; q += 3) {
    const [k, i, j] = [ops[q], ops[q + 1], ops[q + 2]];
    if (k === 0) { assert.strictEqual(i, ia++); assert.strictEqual(j, ib++); assert.strictEqual(a[i], b[j]); eq++; }
    else if (k < 0) assert.strictEqual(i, ia++);
    else assert.strictEqual(j, ib++);
  }
  assert.strictEqual(ia, a.length); assert.strictEqual(ib, b.length);
  assert.strictEqual(eq, lcsLen(a, b), 'diff nie je minimálny');
}
console.log('diffIds: 400 náhodných prípadov OK (minimálny diff)');

// 2. compare: každý riadok oboch strán práve raz, v poradí; hunky sedia
function checkCompare(L, R, o) {
  const c = D.compare(L, R, o);
  let li = 0, ri = 0;
  for (const row of c.rows) {
    if (row.l >= 0) assert.strictEqual(row.l, li++);
    if (row.r >= 0) assert.strictEqual(row.r, ri++);
  }
  assert.strictEqual(li, L.length); assert.strictEqual(ri, R.length);
  for (const h of c.hunks) {
    const ls = c.rows.slice(h.r0, h.r1 + 1).filter((r) => r.l >= 0).map((r) => r.l);
    const rs = c.rows.slice(h.r0, h.r1 + 1).filter((r) => r.r >= 0).map((r) => r.r);
    assert.deepStrictEqual(ls, Array.from({ length: h.lb - h.la }, (_, k) => h.la + k));
    assert.deepStrictEqual(rs, Array.from({ length: h.rb - h.ra }, (_, k) => h.ra + k));
  }
  for (const row of c.rows) if (row.mv >= 0) {
    if (row.t === 'del') assert.strictEqual(c.rows.find((x) => x.t === 'ins' && x.r === row.to).to, row.l);
  }
  return c;
}
const words = ['alfa', 'beta', 'gama', 'delta', '', 'x = 1;', 'return y;', '}', 'function f() {'];
for (let t = 0; t < 300; t++) {
  const L = Array.from({ length: rnd(30) }, () => words[rnd(words.length)] + (rnd(3) ? '' : ' ' + rnd(9)));
  const R = L.filter(() => rnd(5)).map((s) => (rnd(6) ? s : s + ' zmena'));
  for (let k = rnd(4); k > 0; k--) R.splice(rnd(R.length + 1), 0, words[rnd(words.length)]);
  checkCompare(L, R, {}); checkCompare(L, R, { ignoreWs: true, ignoreCase: true });
}
console.log('compare: 600 náhodných prípadov OK');

// 3. konkrétny prípad: zmena v riadku, presun bloku, pridanie
const L = ['def a():', '    return 1', '', 'def b(x):', '    y = x * 2', '    return y', '', 'print(a())'];
const R = ['def b(x):', '    y = x * 3', '    return y', '', 'def a():', '    return 1', '', 'print(a(), b(2))', 'koniec'];
const c = checkCompare(L, R, {});
const show = (row) => `${row.t.padEnd(3)} ${row.mv >= 0 ? (row.mx ? 'MV' : 'mv') : '  '} | ${row.l >= 0 ? L[row.l] : '·'} | ${row.r >= 0 ? R[row.r] : '·'}`;
c.rows.forEach((r) => console.log('  ' + show(r)));
console.log('  stats', JSON.stringify(c.stats));
console.log('  inline', JSON.stringify(D.inline('print(a())', 'print(a(), b(2))')));

// 4. výkon: 20 000 riadkov, 300 zmien
const big = Array.from({ length: 20000 }, (_, i) => `line ${i} ${'x'.repeat(i % 40)}`);
const big2 = big.slice();
for (let k = 0; k < 300; k++) { const p = rnd(big2.length); if (rnd(2)) big2[p] += ' upravené'; else big2.splice(p, 1); }
let t0 = Date.now(); const cb = D.compare(big, big2, {}); console.log(`výkon: 20k riadkov ${Date.now() - t0} ms, ${cb.stats.hunks} blokov`);
const rev = big.slice().reverse(); t0 = Date.now(); D.compare(big.slice(0, 5000), rev.slice(0, 5000), {}); console.log(`výkon: 5k úplne odlišných ${Date.now() - t0} ms`);
