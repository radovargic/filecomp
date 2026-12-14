/* FileComp – porovnanie dvoch textov po riadkoch.
   1. Myersov diff riadkov (lineárna pamäť, delenie v strede ako v diff-match-patch).
   2. V každom bloku zmien sa podobné riadky spárujú (dynamické programovanie nad podobnosťou),
      takže sa zobrazia vedľa seba so zvýraznenými zmenami v riadku.
   3. Riadky, ktoré zmizli na jednom mieste a objavili sa inde, sa označia ako presunuté.
   Výsledok: rows = [{ t, l, r, h, ws, mv, mx, to }], hunks = bloky rozdielov, stats. */
(function (global) {
  'use strict';

  // ---------- Myers diff nad poľami čísel, výstup ako trojice [typ, i, j] v jednom poli ----------
  // typ 0 = rovnaké (i, j), -1 = len vľavo (i), 1 = len vpravo (j)
  function diffIds(a, b, timeoutMs) {
    const out = [];
    const deadline = Date.now() + (timeoutMs || 4000);
    rec(a, 0, a.length, b, 0, b.length, out, deadline);
    return out;
  }

  function rec(a, aLo, aHi, b, bLo, bHi, out, deadline) {
    while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) out.push(0, aLo++, bLo++);
    let aE = aHi, bE = bHi;
    while (aE > aLo && bE > bLo && a[aE - 1] === b[bE - 1]) { aE--; bE--; }
    if (aLo === aE) { for (let j = bLo; j < bE; j++) out.push(1, -1, j); }
    else if (bLo === bE) { for (let i = aLo; i < aE; i++) out.push(-1, i, -1); }
    else {
      const sp = bisect(a, aLo, aE, b, bLo, bE, deadline);
      if (sp && !(sp[0] === aLo && sp[1] === bLo) && !(sp[0] === aE && sp[1] === bE)) {
        rec(a, aLo, sp[0], b, bLo, sp[1], out, deadline);
        rec(a, sp[0], aE, b, sp[1], bE, out, deadline);
      } else {
        for (let i = aLo; i < aE; i++) out.push(-1, i, -1);
        for (let j = bLo; j < bE; j++) out.push(1, -1, j);
      }
    }
    for (let k = 0; k < aHi - aE; k++) out.push(0, aE + k, bE + k);
  }

  // nájde bod, v ktorom sa stretne cesta zo začiatku a z konca (middle snake)
  function bisect(a, aLo, aE, b, bLo, bE, deadline) {
    const n = aE - aLo, m = bE - bLo;
    const maxD = (n + m + 1) >> 1;
    const vOff = maxD, vLen = 2 * maxD + 2;
    const v1 = new Int32Array(vLen).fill(-1), v2 = new Int32Array(vLen).fill(-1);
    v1[vOff + 1] = 0; v2[vOff + 1] = 0;
    const delta = n - m;
    const front = (delta & 1) !== 0;
    let k1s = 0, k1e = 0, k2s = 0, k2e = 0;
    for (let d = 0; d < maxD; d++) {
      if ((d & 31) === 0 && Date.now() > deadline) return null;
      for (let k1 = -d + k1s; k1 <= d - k1e; k1 += 2) {
        const k1o = vOff + k1;
        let x1 = (k1 === -d || (k1 !== d && v1[k1o - 1] < v1[k1o + 1])) ? v1[k1o + 1] : v1[k1o - 1] + 1;
        let y1 = x1 - k1;
        while (x1 < n && y1 < m && a[aLo + x1] === b[bLo + y1]) { x1++; y1++; }
        v1[k1o] = x1;
        if (x1 > n) k1e += 2;
        else if (y1 > m) k1s += 2;
        else if (front) {
          const k2o = vOff + delta - k1;
          if (k2o >= 0 && k2o < vLen && v2[k2o] !== -1 && x1 >= n - v2[k2o]) return [aLo + x1, bLo + y1];
        }
      }
      for (let k2 = -d + k2s; k2 <= d - k2e; k2 += 2) {
        const k2o = vOff + k2;
        let x2 = (k2 === -d || (k2 !== d && v2[k2o - 1] < v2[k2o + 1])) ? v2[k2o + 1] : v2[k2o - 1] + 1;
        let y2 = x2 - k2;
        while (x2 < n && y2 < m && a[aLo + n - x2 - 1] === b[bLo + m - y2 - 1]) { x2++; y2++; }
        v2[k2o] = x2;
        if (x2 > n) k2e += 2;
        else if (y2 > m) k2s += 2;
        else if (!front) {
          const k1o = vOff + delta - k2;
          if (k1o >= 0 && k1o < vLen && v1[k1o] !== -1) {
            const x1 = v1[k1o], y1 = x1 - (k1o - vOff);
            if (x1 >= n - x2) return [aLo + x1, bLo + y1];
          }
        }
      }
    }
    return null;
  }

  // ---------- podobnosť riadkov: Diceov koeficient dvojíc znakov ----------
  function bigrams(s) {
    const m = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const k = s.charCodeAt(i) * 65536 + s.charCodeAt(i + 1);
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }
  function dice(ba, bb, na, nb) {
    if (!na || !nb) return 0;
    let inter = 0;
    const [x, y] = ba.size <= bb.size ? [ba, bb] : [bb, ba];
    for (const [k, c] of x) { const d = y.get(k); if (d) inter += Math.min(c, d); }
    return (2 * inter) / (na + nb);
  }
  function makeSim(kL, kR) {
    const cL = new Map(), cR = new Map();
    const get = (cache, keys, i) => {
      let v = cache.get(i);
      if (!v) { const s = keys[i].trim(); v = { s, b: bigrams(s) }; cache.set(i, v); }
      return v;
    };
    return (i, j) => {
      const a = get(cL, kL, i), b = get(cR, kR, j);
      if (a.s === b.s) return a.s ? 1 : 0.5;
      if (a.s.length < 2 || b.s.length < 2) return 0;
      const la = a.s.length, lb = b.s.length;
      if (Math.min(la, lb) / Math.max(la, lb) < 0.25) return 0;
      return dice(a.b, b.b, la - 1, lb - 1);
    };
  }

  const PAIR_MIN = 0.4;

  // blok zmien: zmazané riadky dels (vľavo), pridané ins (vpravo) -> riadky tabuľky
  function pairHunk(dels, ins, sim, rows) {
    const m = dels.length, n = ins.length;
    const emit = (ops) => {
      let bd = [], bi = [];
      const flush = () => {
        for (const i of bd) rows.push({ t: 'del', l: dels[i], r: -1 });
        for (const j of bi) rows.push({ t: 'ins', l: -1, r: ins[j] });
        bd = []; bi = [];
      };
      for (const [t, i, j] of ops) {
        if (t === 3) { flush(); rows.push({ t: 'chg', l: dels[i], r: ins[j] }); }
        else if (t === 1) bd.push(i); else bi.push(j);
      }
      flush();
    };
    if (!m || !n || m * n > 250000) {
      const ops = [];
      for (let i = 0; i < m; i++) ops.push([1, i, -1]);
      for (let j = 0; j < n; j++) ops.push([2, -1, j]);
      emit(ops);
      return;
    }
    const W = n + 1;
    const S = new Float64Array((m + 1) * W), C = new Uint8Array((m + 1) * W);
    for (let i = 1; i <= m; i++) C[i * W] = 1;
    for (let j = 1; j <= n; j++) C[j] = 2;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        let best = S[(i - 1) * W + j], c = 1;
        const left = S[i * W + j - 1];
        if (left > best) { best = left; c = 2; }
        const s = sim(dels[i - 1], ins[j - 1]);
        if (s >= PAIR_MIN) {
          const diag = S[(i - 1) * W + j - 1] + s;
          if (diag >= best - 1e-9) { best = diag; c = 3; }
        }
        S[i * W + j] = best; C[i * W + j] = c;
      }
    }
    const ops = [];
    let i = m, j = n;
    while (i > 0 || j > 0) {
      const c = C[i * W + j];
      if (c === 3) { ops.push([3, i - 1, j - 1]); i--; j--; }
      else if (c === 1) { ops.push([1, i - 1, -1]); i--; }
      else { ops.push([2, -1, j - 1]); j--; }
    }
    ops.reverse();
    emit(ops);
  }

  // ---------- presuny ----------
  function detectMoves(rows, L, R, kL, kR, sim) {
    const delRowOfL = new Int32Array(L.length).fill(-1), insRowOfR = new Int32Array(R.length).fill(-1);
    rows.forEach((row, i) => {
      if (row.t === 'del') delRowOfL[row.l] = i;
      else if (row.t === 'ins') insRowOfR[row.r] = i;
    });
    const byKey = new Map();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.t !== 'ins') continue;
      const k = kR[row.r];
      if (k.trim().length < 3) continue;
      let arr = byKey.get(k);
      if (!arr) byKey.set(k, (arr = []));
      arr.push(row.r);
    }
    let id = 0;
    const mark = (lRow, rRow) => {
      const a = rows[lRow], b = rows[rRow];
      const exact = kL[a.l] === kR[b.r];
      a.mv = id; a.mx = exact; a.to = b.r;
      b.mv = id; b.mx = exact; b.to = a.l;
    };
    const SIMILAR = 0.6;
    // presunuté súvislé úseky: začínajú rovnakým riadkom, pokračujú rovnakými alebo podobnými riadkami
    for (let li = 0; li < L.length; li++) {
      const ri0 = delRowOfL[li];
      if (ri0 < 0 || rows[ri0].mv >= 0) continue;
      const cands = byKey.get(kL[li]);
      if (!cands) continue;
      let bestR = -1, bestLen = 0, bestChars = 0;
      for (const rj of cands) {
        if (rows[insRowOfR[rj]].mv >= 0) continue;
        let len = 0, chars = 0;
        while (li + len < L.length && rj + len < R.length) {
          const a = delRowOfL[li + len], b = insRowOfR[rj + len];
          if (a < 0 || b < 0 || rows[a].mv >= 0 || rows[b].mv >= 0) break;
          const same = kL[li + len] === kR[rj + len];
          if (!same && sim(li + len, rj + len) < SIMILAR) break;
          chars += same ? kL[li + len].trim().length : 0; len++;
        }
        if (chars > bestChars) { bestChars = chars; bestLen = len; bestR = rj; }
      }
      if (bestR >= 0 && bestChars >= 8) {
        for (let k = 0; k < bestLen; k++) mark(delRowOfL[li + k], insRowOfR[bestR + k]);
        id++;
        li += bestLen - 1;
      }
    }
    // presunuté a zároveň upravené riadky (podobné, nie rovnaké)
    const dl = [], il = [];
    rows.forEach((row, i) => {
      if (row.mv >= 0) return;
      if (row.t === 'del' && kL[row.l].trim().length >= 8) dl.push(i);
      else if (row.t === 'ins' && kR[row.r].trim().length >= 8) il.push(i);
    });
    if (dl.length && il.length && dl.length * il.length <= 200000) {
      const cand = [];
      for (const a of dl) for (const b of il) {
        const s = sim(rows[a].l, rows[b].r);
        if (s >= 0.6) cand.push([s, a, b]);
      }
      cand.sort((x, y) => y[0] - x[0]);
      for (const [, a, b] of cand) {
        if (rows[a].mv >= 0 || rows[b].mv >= 0) continue;
        mark(a, b); id++;
      }
    }
    return id;
  }

  function keyOf(s, o) {
    let k = s;
    if (o.ignoreWs) k = k.replace(/\s+/g, ' ').trim();
    if (o.ignoreCase) k = k.toLowerCase();
    return k;
  }

  // ---------- hlavné porovnanie ----------
  function compare(L, R, o) {
    o = o || {};
    const ids = new Map();
    const kL = L.map((s) => keyOf(s, o)), kR = R.map((s) => keyOf(s, o));
    const idOf = (k) => { let v = ids.get(k); if (v === undefined) ids.set(k, (v = ids.size)); return v; };
    const aL = Int32Array.from(kL, idOf), aR = Int32Array.from(kR, idOf);
    const ops = diffIds(aL, aR, o.timeout);
    const sim = makeSim(kL, kR);
    const rows = [];
    let dels = [], ins = [];
    const flush = () => {
      if (dels.length || ins.length) pairHunk(dels, ins, sim, rows);
      dels = []; ins = [];
    };
    for (let q = 0; q < ops.length; q += 3) {
      const t = ops[q], i = ops[q + 1], j = ops[q + 2];
      if (t === 0) { flush(); rows.push({ t: 'eq', l: i, r: j, ws: L[i] !== R[j] }); }
      else if (t < 0) dels.push(i); else ins.push(j);
    }
    flush();
    for (const row of rows) { row.h = -1; row.mv = -1; row.to = -1; row.mx = false; }
    const moves = detectMoves(rows, L, R, kL, kR, sim);

    const hunks = [];
    let h = null, lc = 0, rc = 0;
    const st = { chg: 0, del: 0, ins: 0, moved: 0, ws: 0 };
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.t === 'eq') {
        if (h) { h.r1 = i - 1; h.lb = lc; h.rb = rc; h = null; }
        if (row.ws) st.ws++;
      } else {
        if (!h) { h = { r0: i, r1: i, la: lc, lb: lc, ra: rc, rb: rc }; hunks.push(h); }
        row.h = hunks.length - 1;
        if (row.mv >= 0) st.moved++;
        else st[row.t]++;
      }
      if (row.l >= 0) lc++;
      if (row.r >= 0) rc++;
    }
    if (h) { h.r1 = rows.length - 1; h.lb = lc; h.rb = rc; }
    st.hunks = hunks.length;
    st.moves = moves;
    return { rows, hunks, stats: st };
  }

  // ---------- zmeny v rámci riadku (po slovách) ----------
  const TOK = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
  function inline(a, b) {
    const ta = a.match(TOK) || [], tb = b.match(TOK) || [];
    const ids = new Map();
    const idOf = (k) => { let v = ids.get(k); if (v === undefined) ids.set(k, (v = ids.size)); return v; };
    const ops = diffIds(Int32Array.from(ta, idOf), Int32Array.from(tb, idOf), 200);
    const sa = [], sb = [];
    const push = (arr, t, s) => {
      const last = arr[arr.length - 1];
      if (last && last[0] === t) last[1] += s; else arr.push([t, s]);
    };
    for (let q = 0; q < ops.length; q += 3) {
      const t = ops[q];
      if (t === 0) { push(sa, 0, ta[ops[q + 1]]); push(sb, 0, tb[ops[q + 2]]); }
      else if (t < 0) push(sa, -1, ta[ops[q + 1]]);
      else push(sb, 1, tb[ops[q + 2]]);
    }
    // samotná medzera medzi dvoma zmenami sa pridá k zmene (čitateľnejšie)
    for (const arr of [sa, sb]) {
      for (let k = 1; k < arr.length - 1; k++) {
        if (arr[k][0] === 0 && arr[k - 1][0] !== 0 && arr[k + 1][0] !== 0 && /^\s{1,2}$/.test(arr[k][1])) arr[k][0] = arr[k - 1][0];
      }
    }
    const merge = (arr) => arr.reduce((acc, x) => {
      const last = acc[acc.length - 1];
      if (last && last[0] === x[0]) last[1] += x[1]; else acc.push([x[0], x[1]]);
      return acc;
    }, []);
    return [merge(sa), merge(sb)];
  }

  const api = { compare, inline, diffIds };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.FcDiff = api;
})(typeof window !== 'undefined' ? window : globalThis);
