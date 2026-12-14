/* FileComp – úplná história úprav oboch strán.
   Každý krok je záznam so zmenou textu vľavo / vpravo ({p, d, i}: pozícia, zmazané, vložené),
   so zmenou mena súboru / konca riadkov alebo s výmenou strán. Záznamy tvoria strom:
   po návrate späť a novej úprave sa nič nestratí, vznikne vetva a k starým krokom sa dá vrátiť.
   Formát súboru .fchist: { format: "filecomp-history", version: 1, cur, entries, … }. */
(function (global) {
  'use strict';

  const META = ['name', 'eol'];
  const SIDES = ['L', 'R'];

  function emptySide() { return { text: '', name: '', eol: '\n' }; }
  function emptyState() { return { L: emptySide(), R: emptySide() }; }

  function patch(a, b) {
    if (a === b) return null;
    const n = Math.min(a.length, b.length);
    let p = 0;
    while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
    let s = 0;
    while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
    return { p, d: a.slice(p, a.length - s), i: b.slice(p, b.length - s) };
  }
  function fwd(t, q) {
    if (t.substr(q.p, q.d.length) !== q.d) throw new Error('history is inconsistent');
    return t.slice(0, q.p) + q.i + t.slice(q.p + q.d.length);
  }
  function back(t, q) {
    if (t.substr(q.p, q.i.length) !== q.i) throw new Error('history is inconsistent');
    return t.slice(0, q.p) + q.d + t.slice(q.p + q.i.length);
  }

  function apply(state, e, dir) {
    if (e.swap) return { L: state.R, R: state.L };
    const ns = { L: state.L, R: state.R };
    for (const side of SIDES) {
      const q = e[side], m = e.meta && e.meta[side];
      if (!q && !m) continue;
      const o = Object.assign({}, state[side]);
      if (q) o.text = dir > 0 ? fwd(o.text, q) : back(o.text, q);
      if (m) for (const k of Object.keys(m)) o[k] = m[k][dir > 0 ? 1 : 0];
      ns[side] = o;
    }
    return ns;
  }

  class History {
    constructor() {
      this.entries = [{ id: 0, parent: -1, t: Date.now(), op: 'start', desc: 'Start' }];
      this.cur = 0;
      this.state = emptyState();
      this.redoTo = new Map();
      this._index();
    }

    _index() {
      this.byId = new Map(); this.kids = new Map();
      for (const e of this.entries) {
        this.byId.set(e.id, e);
        this.kids.set(e.id, []);
        if (e.parent >= 0) {
          if (!this.kids.has(e.parent)) throw new Error('bad history: missing parent of step ' + e.id);
          this.kids.get(e.parent).push(e.id);
        }
      }
    }

    _add(e) {
      this.entries.push(e);
      this.byId.set(e.id, e);
      this.kids.set(e.id, []);
      this.kids.get(e.parent).push(e.id);
      this.cur = e.id;
    }

    get size() { return this.entries.length; }
    get current() { return this.byId.get(this.cur); }

    // zapíše nový stav ako krok; ak sa nič nezmenilo, vráti null
    commit(ns, op, desc, extra) {
      const s = this.state;
      const e = { id: this.entries.length, parent: this.cur, t: Date.now(), op, desc };
      let changed = false;
      for (const side of SIDES) {
        const q = patch(s[side].text, ns[side].text);
        if (q) { e[side] = q; changed = true; }
        const m = {};
        for (const k of META) if (s[side][k] !== ns[side][k]) m[k] = [s[side][k], ns[side][k]];
        if (Object.keys(m).length) { (e.meta = e.meta || {})[side] = m; changed = true; }
      }
      if (!changed) return null;
      if (extra) Object.assign(e, extra);
      this._add(e);
      this.state = { L: Object.assign({}, ns.L), R: Object.assign({}, ns.R) };
      return e;
    }

    commitSwap(desc) {
      const e = { id: this.entries.length, parent: this.cur, t: Date.now(), op: 'swap', desc, swap: true };
      this._add(e);
      this.state = { L: this.state.R, R: this.state.L };
      return e;
    }

    // prejde na ľubovoľný krok (cez spoločného predka)
    goto(id) {
      if (!this.byId.has(id) || id === this.cur) return false;
      const chain = [], onChain = new Set();
      for (let x = id; x >= 0; x = this.byId.get(x).parent) { chain.push(x); onChain.add(x); }
      let st = this.state, c = this.cur;
      while (!onChain.has(c)) { const e = this.byId.get(c); st = apply(st, e, -1); c = e.parent; }
      for (let k = chain.indexOf(c) - 1; k >= 0; k--) st = apply(st, this.byId.get(chain[k]), +1);
      this.state = st;
      this.cur = id;
      return true;
    }

    canUndo() { return this.current.parent >= 0; }
    canRedo() { return this.kids.get(this.cur).length > 0; }

    undo() {
      const e = this.current;
      if (e.parent < 0) return null;
      this.redoTo.set(e.parent, e.id);
      this.goto(e.parent);
      return e;
    }

    redo() {
      const ks = this.kids.get(this.cur);
      if (!ks.length) return null;
      let t = this.redoTo.get(this.cur);
      if (t === undefined || !ks.includes(t)) t = ks[ks.length - 1];
      this.goto(t);
      return this.byId.get(t);
    }

    // kroky na ceste od začiatku k aktuálnemu
    pathSet() {
      const s = new Set();
      for (let x = this.cur; x >= 0; x = this.byId.get(x).parent) s.add(x);
      return s;
    }

    toJSON() { return { cur: this.cur, entries: this.entries }; }

    // obnoví históriu; s uloženým stavom (snapshot) bez prehrávania, inak prehraním od začiatku
    static fromJSON(o, snapshot) {
      if (!o || !Array.isArray(o.entries) || !o.entries.length) throw new Error('no history steps');
      o.entries.forEach((e, i) => {
        if (!e || e.id !== i || (i > 0 && !(e.parent >= 0 && e.parent < i))) throw new Error('bad history step ' + i);
      });
      const h = new History();
      h.entries = o.entries;
      h._index();
      const cur = Number.isInteger(o.cur) && h.byId.has(o.cur) ? o.cur : h.entries.length - 1;
      if (snapshot && snapshot.L && snapshot.R) {
        h.state = { L: Object.assign(emptySide(), snapshot.L), R: Object.assign(emptySide(), snapshot.R) };
        h.cur = cur;
      } else {
        h.goto(cur);
      }
      return h;
    }

    // overí, že sa celá história dá prehrať (každý krok aj späť)
    verify() {
      const saveState = this.state, saveCur = this.cur;
      try {
        for (const e of this.entries) this.goto(e.id);
        this.goto(saveCur);
        const a = this.state;
        return a.L.text === saveState.L.text && a.R.text === saveState.R.text;
      } catch (err) {
        this.state = saveState; this.cur = saveCur;
        return false;
      }
    }

    serialize(extra) {
      return JSON.stringify(Object.assign({ format: 'filecomp-history', version: 1 }, extra || {}, { cur: this.cur, entries: this.entries }));
    }

    static parse(text) {
      const o = JSON.parse(text);
      if (!o || o.format !== 'filecomp-history') throw new Error('not a FileComp history file');
      if (o.version > 1) throw new Error('history file from a newer FileComp version');
      return { history: History.fromJSON(o), data: o };
    }
  }

  const api = { History, create: () => new History(), fromJSON: History.fromJSON, parse: History.parse, emptyState, patch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.FcHistory = api;
})(typeof window !== 'undefined' ? window : globalThis);
