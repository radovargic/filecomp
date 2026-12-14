// node tests/test_history.js – história: vetvenie, undo/redo, skok na ľubovoľný krok, uloženie a načítanie
const H = require('../js/history.js');
const assert = require('assert');
let seed = 11; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const chars = 'ab \nčšž😀xyz';
const mut = (t) => { const p = rnd(t.length + 1), d = rnd(4); let ins = ''; for (let k = rnd(5); k > 0; k--) ins += chars[rnd(chars.length)]; return t.slice(0, p) + ins + t.slice(p + d); };

const h = H.create();
const snap = new Map([[0, JSON.stringify(h.state)]]);
for (let step = 0; step < 600; step++) {
  const r = rnd(10);
  if (r < 5) {
    const s = h.state, ns = { L: { ...s.L }, R: { ...s.R } };
    if (rnd(2)) ns.L.text = mut(ns.L.text); else ns.R.text = mut(ns.R.text);
    if (!rnd(15)) ns.L.name = 'f' + rnd(9) + '.txt';
    if (!rnd(20)) ns.R.eol = rnd(2) ? '\r\n' : '\n';
    const e = h.commit(ns, 'edit', 'edit ' + step);
    if (e) snap.set(e.id, JSON.stringify(h.state));
  } else if (r === 5) { const e = h.commitSwap('swap'); snap.set(e.id, JSON.stringify(h.state)); }
  else if (r === 6) h.undo();
  else if (r === 7) h.redo();
  else { h.goto(rnd(h.size)); }
  assert.strictEqual(JSON.stringify(h.state), snap.get(h.cur), 'stav nesedí po kroku ' + step);
}
console.log(`história: 600 náhodných operácií, ${h.size} krokov, ${h.entries.filter((e) => e.parent >= 0 && h.kids.get(e.parent).length > 1).length} vetvení – OK`);

// každý krok sa dá dosiahnuť z každého
for (let k = 0; k < 300; k++) { const id = rnd(h.size); h.goto(id); assert.strictEqual(JSON.stringify(h.state), snap.get(id)); }
assert.ok(h.verify());

// uloženie a načítanie (prehraním od začiatku)
const text = h.serialize({ app: 'test' });
const { history: h2 } = H.parse(text);
assert.strictEqual(h2.cur, h.cur);
assert.strictEqual(JSON.stringify(h2.state), JSON.stringify(h.state));
for (let k = 0; k < 100; k++) { const id = rnd(h2.size); h2.goto(id); assert.strictEqual(JSON.stringify(h2.state), snap.get(id)); }
console.log(`uloženie/načítanie .fchist (${(text.length / 1024).toFixed(1)} kB) – OK`);

// poškodený súbor sa odmietne
const bad = JSON.parse(text); bad.entries[5].L = { p: 0, d: 'nesedí', i: '' };
const hb = H.fromJSON(bad); assert.strictEqual(hb.verify(), false);
console.log('poškodená história sa rozpozná – OK');
