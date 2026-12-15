/* FileComp – porovnanie dvoch textových súborov vedľa seba s úplnou históriou úprav.
   Stav (texty, mená, konce riadkov) drží FcHistory; po každej zmene sa texty znova porovnajú (FcDiff)
   a tabuľka sa prekreslí. Všetky úpravy (kopírovanie, presun, mazanie, editácia, otvorenie súboru,
   výmena strán) idú cez commit() a dajú sa vrátiť. Relácia sa priebežne ukladá do IndexedDB. */
(function () {
  'use strict';

  const APP_VERSION = '1.2';
  const D = window.FcDiff, FH = window.FcHistory;
  const $ = (id) => document.getElementById(id);
  const OTHER = { L: 'R', R: 'L' };
  const SNAME = { L: 'left', R: 'right' };
  const TO_ARROW = { L: '←', R: '→' };
  const OPTS_KEY = 'filecomp:opts';
  const CTX_CHOICES = [0, 1, 3, 5];  // koľko rovnakých riadkov nechať okolo rozdielu v režime „Only differences“
  const HIST_PAGE = 300;

  // ---------- stav ----------
  let hist = FH.create();
  let cmp = { rows: [], hunks: [], stats: {} };
  const lines = { L: [], R: [] };
  const pre = { L: new Int32Array(1), R: new Int32Array(1) };   // pre[s][i] = počet riadkov strany s v riadkoch tabuľky < i
  const rowOf = { L: new Int32Array(0), R: new Int32Array(0) }; // rowOf[s][riadok] = riadok tabuľky
  let sel = null;          // { side, a, b } vybrané riadky strany (b exkluzívne)
  let anchor = null;       // { side, line } začiatok výberu myšou
  let curHunk = -1;
  let expanded = new Set();
  let histLimit = HIST_PAGE;
  let savedByName = new Map();   // meno súboru -> text pri poslednom otvorení / uložení
  let handles = new Map();       // meno súboru -> FileSystemFileHandle (uloženie na pôvodné miesto)
  let editing = null;            // rozpísaná úprava riadku
  const opts = Object.assign({ ignoreWs: false, ignoreCase: false, onlyDiff: false, ctx: 0, showHist: true }, readJSON(localStorage.getItem(OPTS_KEY)));

  function readJSON(s) { try { return JSON.parse(s) || {}; } catch (e) { return {}; } }
  function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  const st = () => hist.state;

  function splitLines(text) {
    if (!text) return [];
    const a = text.split('\n');
    if (a[a.length - 1] === '') a.pop();
    return a;
  }
  function finalNL(side) {
    const t = st()[side].text, o = st()[OTHER[side]].text;
    return t ? t.endsWith('\n') : (o ? o.endsWith('\n') : true);
  }
  function joinLines(arr, nl) { return arr.length ? arr.join('\n') + (nl ? '\n' : '') : ''; }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const rangeTxt = (a, b) => (b - a === 1 ? 'line ' + (a + 1) : 'lines ' + (a + 1) + '–' + b);

  // ---------- zmeny stavu ----------
  function commitLines(changes, op, desc, after) {
    const s = st();
    const ns = { L: s.L, R: s.R };
    for (const side of Object.keys(changes)) ns[side] = Object.assign({}, s[side], { text: joinLines(changes[side], finalNL(side)) });
    const e = hist.commit(ns, op, desc);
    if (!e) { toast('Nothing changed'); return null; }
    if (after) after();
    changed();
    return e;
  }

  function changed() {
    expanded = new Set();
    persist();
    render();
  }

  // riadky strany side v riadkoch tabuľky r0..r1 → [a, b)
  const rangeIn = (side, r0, r1) => [pre[side][r0], pre[side][r1 + 1]];

  function selRows() {
    if (!sel) return null;
    return [rowOf[sel.side][sel.a], rowOf[sel.side][sel.b - 1]];
  }

  // skopíruje obsah riadkov tabuľky r0..r1 zo strany from na druhú stranu
  // mode: 'replace' (nahradí riadky oproti), 'insert' (vloží za ne), 'move' (nahradí a zo zdroja zmaže)
  function copyRows(from, r0, r1, mode, what, selectResult = true) {
    const to = OTHER[from];
    const [fa, fb] = rangeIn(from, r0, r1), [ta, tb] = rangeIn(to, r0, r1);
    const F = lines[from], T = lines[to];
    const chunk = F.slice(fa, fb);
    if (!chunk.length && mode !== 'replace') { toast('There are no lines to copy on the ' + SNAME[from]); return; }
    const at = mode === 'insert' ? tb : ta;
    const ch = { [to]: mode === 'insert' ? T.slice(0, tb).concat(chunk, T.slice(tb)) : T.slice(0, ta).concat(chunk, T.slice(tb)) };
    if (mode === 'move') ch[from] = F.slice(0, fa).concat(F.slice(fb));
    const src = chunk.length ? rangeTxt(fa, fb) : '';
    const dst = tb > ta ? rangeTxt(ta, tb) : 'after line ' + ta;
    const verb = mode === 'insert' ? 'Inserted' : mode === 'move' ? 'Moved' : 'Copied';
    const desc = !chunk.length
      ? `Removed ${dst} on the ${SNAME[to]} to match the ${SNAME[from]}`
      : `${verb} ${what || ''}${SNAME[from]} ${src} → ${SNAME[to]}` +
        (mode === 'insert' ? ` (after line ${tb})` : tb > ta ? ` (replacing ${dst})` : ` (${dst})`);
    commitLines(ch, mode, desc, () => {
      sel = selectResult && chunk.length ? { side: to, a: at, b: at + chunk.length } : null;
      anchor = null;
    });
  }

  function copyHunk(h, to) {
    const hk = cmp.hunks[h];
    if (!hk) return;
    const keep = hk.r0;
    sel = null;
    curHunk = -1;
    copyRows(OTHER[to], hk.r0, hk.r1, 'replace', 'block ', false);
    // ďalší rozdiel od toho istého miesta
    curHunk = cmp.hunks.findIndex((x) => x.r1 >= keep);
    renderCtx(); markCurrent();
  }

  function copySel(mode) {
    if (!sel) return;
    const [r0, r1] = selRows();
    copyRows(sel.side, r0, r1, mode);
  }

  function deleteSel() {
    if (!sel) return;
    const { side, a, b } = sel;
    const X = lines[side];
    commitLines({ [side]: X.slice(0, a).concat(X.slice(b)) }, 'delete', `Deleted ${rangeTxt(a, b)} (${SNAME[side]})`, () => {
      sel = null;
    });
  }

  function moveSel(dir) {
    if (!sel) return;
    const { side, a, b } = sel;
    const X = lines[side].slice();
    if ((dir < 0 && a === 0) || (dir > 0 && b >= X.length)) return;
    if (dir < 0) { const [x] = X.splice(a - 1, 1); X.splice(b - 1, 0, x); }
    else { const [x] = X.splice(b, 1); X.splice(a, 0, x); }
    commitLines({ [side]: X }, 'move', `Moved ${rangeTxt(a, b)} ${dir < 0 ? 'up' : 'down'} (${SNAME[side]})`, () => {
      sel = { side, a: a + dir, b: b + dir };
    });
    if (sel) scrollToRow(rowOf[side][sel.a], null);
  }

  function swapSides() {
    if (!st().L.text && !st().R.text) return;
    hist.commitSwap('Swapped left and right');
    if (sel) sel = { side: OTHER[sel.side], a: sel.a, b: sel.b };
    changed();
  }

  function undo() {
    if (editing) return;
    const e = hist.undo();
    if (!e) { toast('Nothing to undo'); return; }
    sel = null; changed();
    toast('Undone: ' + e.desc);
  }
  function redo() {
    if (editing) return;
    const e = hist.redo();
    if (!e) { toast('Nothing to redo'); return; }
    sel = null; changed();
    toast('Redone: ' + e.desc);
  }
  function gotoStep(id) {
    if (editing) finishEdit(false);
    if (!hist.goto(id)) return;
    sel = null; changed();
  }

  // ---------- súbory ----------
  function dirty(side) {
    const s = st()[side];
    const saved = savedByName.has(s.name) ? savedByName.get(s.name) : '';
    return s.text !== saved;
  }

  function looksBinary(raw) { return /\u0000/.test(raw.slice(0, 8000)); }

  async function loadIntoSide(side, name, raw, handle) {
    if (/\.fchist$/i.test(name) || /^\s*\{\s*"format"\s*:\s*"filecomp-history"/.test(raw.slice(0, 200))) { await openHistoryText(name, raw); return; }
    if (looksBinary(raw) && !(await ask(`“${name}” does not look like a text file. Open it anyway?`, { yes: 'Open' }))) return;
    const crlf = (raw.match(/\r\n/g) || []).length, lf = (raw.match(/\n/g) || []).length;
    const eol = crlf && crlf * 2 >= lf ? '\r\n' : '\n';
    const text = raw.replace(/\r\n?/g, '\n');
    const s = st();
    const ns = { L: s.L, R: s.R };
    ns[side] = { text, name, eol };
    if (handle) handles.set(name, handle);
    const e = hist.commit(ns, 'open', `Opened ${name} (${SNAME[side]})`);
    savedByName.set(name, text);
    if (!e) { toast(name + ' is already open on the ' + SNAME[side]); persist(); render(); return; }
    sel = null; curHunk = -1;
    changed();
    if (cmp.hunks.length) { curHunk = 0; renderCtx(); markCurrent(); }
  }

  async function openSide(side) {
    if (window.showOpenFilePicker) {
      try {
        const [h] = await window.showOpenFilePicker({ multiple: false });
        const f = await h.getFile();
        await loadIntoSide(side, f.name, await f.text(), h);
      } catch (e) { if (e.name !== 'AbortError') toast('Could not open the file: ' + e.message); }
      return;
    }
    $('file' + side).click();
  }

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: type || 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function saveSide(side) {
    if (editing) finishEdit(true);
    const s = st()[side];
    if (!s.text && !s.name) { toast('The ' + SNAME[side] + ' panel is empty'); return false; }
    const name = s.name || (side === 'L' ? 'left.txt' : 'right.txt');
    const out = s.eol === '\r\n' ? s.text.replace(/\n/g, '\r\n') : s.text;
    const h = handles.get(s.name);
    if (h && h.createWritable) {
      try {
        if (h.requestPermission && (await h.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('permission denied');
        const w = await h.createWritable();
        await w.write(out); await w.close();
        savedByName.set(s.name, s.text); persist(); renderHeads();
        toast('Saved ' + name);
        return true;
      } catch (e) { toast('Could not write to the original file (' + e.message + ') – downloading instead'); }
    }
    download(name, out);
    savedByName.set(s.name, s.text); persist(); renderHeads();
    toast('Downloaded ' + name);
    return true;
  }

  async function saveAll() {
    const ds = ['L', 'R'].filter(dirty);
    if (!ds.length) { toast('Both sides are saved'); return; }
    for (const s of ds) await saveSide(s);
  }

  const baseName = (n) => (n || '').replace(/\.[^.]*$/, '') || 'text';
  function histFileName() { return `${baseName(st().L.name)} vs ${baseName(st().R.name)}.fchist`.replace(/[\\/:*?"<>|]+/g, '_'); }

  function saveHistory() {
    if (hist.size <= 1) { toast('The history is empty'); return; }
    const text = hist.serialize({ app: 'FileComp ' + APP_VERSION, saved: new Date().toISOString(), files: { L: st().L.name, R: st().R.name }, savedFiles: [...savedByName] });
    download(histFileName(), text, 'application/json');
    toast(`History saved (${plural(hist.size - 1, 'step')})`);
  }

  async function openHistoryText(name, text) {
    let res;
    try { res = FH.parse(text); } catch (e) { toast('Could not open ' + name + ': ' + e.message); return; }
    if (hist.size > 1 && !(await ask(`Replace the current comparison and its history (${plural(hist.size - 1, 'step')}) with “${name}”?\nTip: save the current history first.`, { yes: 'Replace' }))) return;
    if (!res.history.verify()) { await ask(`“${name}” is damaged: some steps cannot be replayed.`, { yes: 'OK', noCancel: true }); return; }
    hist = res.history;
    savedByName = new Map(Array.isArray(res.data.savedFiles) ? res.data.savedFiles : []);
    sel = null; curHunk = -1; histLimit = HIST_PAGE;
    changed();
    toast(`History loaded – ${plural(hist.size - 1, 'step')}`);
  }

  async function newComparison() {
    if (hist.size > 1) {
      const r = await ask('Start a new comparison? The current history will be cleared.', { yes: 'Clear', alt: 'Save history first' });
      if (r === 'alt') { saveHistory(); return; }
      if (!r) return;
    }
    hist = FH.create();
    savedByName = new Map(); handles = new Map();
    sel = null; curHunk = -1; histLimit = HIST_PAGE;
    changed();
  }

  // ---------- úprava riadku priamo v tabuľke ----------
  function startEdit(side, row) {
    if (editing) finishEdit(true);
    const r = cmp.rows[row];
    if (!r) return;
    const li = side === 'L' ? r.l : r.r;
    const cell = document.querySelector(`.row[data-r="${row}"] > .tx[data-s="${side}"]`);
    if (!cell) return;
    const ta = document.createElement('textarea');
    ta.className = 'line-edit';
    ta.spellcheck = false;
    ta.value = li >= 0 ? lines[side][li] : '';
    cell.textContent = '';
    cell.appendChild(ta);
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.addEventListener('input', fit);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finishEdit(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finishEdit(false); }
      else if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '\t'); }
      e.stopPropagation();
    });
    ta.addEventListener('blur', () => setTimeout(() => { if (editing && editing.ta === ta) finishEdit(true); }, 0));
    editing = { side, row, li, at: pre[side][row], ta };
    fit(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function finishEdit(save) {
    const ed = editing;
    if (!ed) return;
    editing = null;
    const val = ed.ta.value.replace(/\r\n?/g, '\n');
    const X = lines[ed.side];
    if (save && ed.li >= 0 && val !== X[ed.li]) {
      const nl = val.split('\n');
      commitLines({ [ed.side]: X.slice(0, ed.li).concat(nl, X.slice(ed.li + 1)) }, 'edit',
        `Edited line ${ed.li + 1}${nl.length > 1 ? ` (now ${nl.length} lines)` : ''} (${SNAME[ed.side]})`);
      return;
    }
    if (save && ed.li < 0 && val !== '') {
      const nl = val.split('\n');
      commitLines({ [ed.side]: X.slice(0, ed.at).concat(nl, X.slice(ed.at)) }, 'insert',
        `Typed ${plural(nl.length, 'new line')} after line ${ed.at} (${SNAME[ed.side]})`, () => {
          sel = { side: ed.side, a: ed.at, b: ed.at + nl.length };
        });
      return;
    }
    render();
  }

  // ---------- úprava celého textu ----------
  let editSide = null;
  function openEditDialog(side) {
    if (editing) finishEdit(true);
    editSide = side;
    $('editTitle').textContent = `Edit the ${SNAME[side]} text` + (st()[side].name ? ` – ${st()[side].name}` : ' (paste or type)');
    $('editText').value = st()[side].text;
    $('editDlg').hidden = false;
    $('editText').focus();
  }
  function closeEditDialog(apply) {
    const side = editSide;
    $('editDlg').hidden = true;
    editSide = null;
    if (!apply || !side) return;
    const text = $('editText').value.replace(/\r\n?/g, '\n');
    const s = st();
    if (text === s[side].text) return;
    const ns = { L: s.L, R: s.R };
    ns[side] = Object.assign({}, s[side], { text });
    hist.commit(ns, 'edit-all', s[side].text ? `Edited the ${SNAME[side]} text` : `Pasted text (${SNAME[side]})`);
    sel = null;
    changed();
  }

  // ---------- vykreslenie ----------
  function recompute() {
    const s = st();
    lines.L = splitLines(s.L.text);
    lines.R = splitLines(s.R.text);
    cmp = D.compare(lines.L, lines.R, { ignoreWs: opts.ignoreWs, ignoreCase: opts.ignoreCase });
    const rows = cmp.rows, n = rows.length;
    for (const side of ['L', 'R']) { pre[side] = new Int32Array(n + 1); rowOf[side] = new Int32Array(lines[side].length); }
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      pre.L[i + 1] = pre.L[i] + (r.l >= 0 ? 1 : 0);
      pre.R[i + 1] = pre.R[i] + (r.r >= 0 ? 1 : 0);
      if (r.l >= 0) rowOf.L[r.l] = i;
      if (r.r >= 0) rowOf.R[r.r] = i;
    }
    if (curHunk >= cmp.hunks.length) curHunk = cmp.hunks.length - 1;
    if (sel) {
      const len = lines[sel.side].length;
      sel.b = Math.min(sel.b, len);
      if (sel.a >= sel.b) sel = null;
    }
  }

  function segHtml(segs) {
    let h = '';
    for (const [t, s] of segs) h += t ? '<span class="x">' + esc(s) + '</span>' : esc(s);
    return h;
  }

  function rowHtml(i, sr) {
    const r = cmp.rows[i];
    let cls = 'row t-' + r.t;
    if (r.ws) cls += ' ws';
    if (r.mv >= 0) cls += r.mx ? ' mv' : ' mv mvs';
    if (r.h >= 0) {
      const h = cmp.hunks[r.h];
      if (h.r0 === i) cls += ' hs';
      if (h.r1 === i) cls += ' he';
      if (r.h === curHunk) cls += ' cur';
    }
    if (sr && i >= sr[0] && i <= sr[1]) cls += ' sel' + sel.side;
    let segs = null;
    if (r.t === 'chg' || r.ws) segs = D.inline(lines.L[r.l], lines.R[r.r]);
    let mid = '';
    if (r.h >= 0 && cmp.hunks[r.h].r0 === i) {
      mid = `<button type="button" class="cp" data-cp="R" data-h="${r.h}" title="Copy this block to the right (⌥→)">→</button>` +
            `<button type="button" class="cp" data-cp="L" data-h="${r.h}" title="Copy this block to the left (⌥←)">←</button>`;
    }
    return `<div class="${cls}" data-r="${i}">` +
      `<div class="ln" data-s="L">${r.l >= 0 ? r.l + 1 : ''}</div>${cellHtml('L', r, segs)}` +
      `<div class="mid">${mid}</div>` +
      `<div class="ln" data-s="R">${r.r >= 0 ? r.r + 1 : ''}</div>${cellHtml('R', r, segs)}</div>`;
  }

  function cellHtml(side, r, segs) {
    const li = side === 'L' ? r.l : r.r;
    if (li < 0) return `<div class="tx gap" data-s="${side}" title="Double-click to type a new line here"></div>`;
    let html;
    if (segs) html = segHtml(side === 'L' ? segs[0] : segs[1]);
    else if (r.mv >= 0 && !r.mx) {
      const s2 = side === 'L' ? D.inline(lines.L[li], lines.R[r.to]) : D.inline(lines.L[r.to], lines.R[li]);
      html = segHtml(side === 'L' ? s2[0] : s2[1]);
    } else html = esc(lines[side][li]);
    if (r.mv >= 0) {
      const o = OTHER[side];
      html = `<span class="mvtag" data-go="${o}:${r.to}" title="Moved${r.mx ? '' : ' and changed'} – the matching line is ${SNAME[o]} line ${r.to + 1}. Click to jump there.">${side === 'L' ? '⇢' : '⇠'} ${r.to + 1}</span>` + html;
    }
    return `<div class="tx" data-s="${side}">${html}</div>`;
  }

  function renderGrid() {
    const rows = cmp.rows, n = rows.length;
    const sr = selRows();
    let vis = null;
    if (opts.onlyDiff) {
      const CTX = CTX_CHOICES.includes(opts.ctx) ? opts.ctx : 0;
      vis = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (rows[i].t !== 'eq' || rows[i].ws) for (let k = Math.max(0, i - CTX); k <= Math.min(n - 1, i + CTX); k++) vis[k] = 1;
      }
      if (sr) for (let k = sr[0]; k <= sr[1]; k++) vis[k] = 1;
    }
    const out = ['<div class="blk">'];
    let count = 0;
    const emit = (i) => {
      out.push(rowHtml(i, sr));
      if (++count % 100 === 0) out.push('</div><div class="blk">');
    };
    for (let i = 0; i < n;) {
      if (vis && !vis[i]) {
        let j = i;
        while (j < n && !vis[j]) j++;
        if (expanded.has(i)) { for (let k = i; k < j; k++) emit(k); }
        else out.push(`<button type="button" class="fold" data-fold="${i}">⋯ ${plural(j - i, 'equal line')} hidden – click to show ⋯</button>`);
        i = j;
        continue;
      }
      emit(i); i++;
    }
    out.push('</div>');
    const g = $('grid'), top = g.scrollTop;
    g.innerHTML = out.join('');
    g.scrollTop = top;
    $('welcome').hidden = !!(st().L.text || st().R.text || st().L.name || st().R.name);
  }

  function renderHeads() {
    for (const side of ['L', 'R']) {
      const s = st()[side];
      $('name' + side).textContent = s.name || (s.text ? '(pasted text)' : '—');
      $('name' + side).title = s.name;
      $('dirty' + side).hidden = !dirty(side);
      const n = lines[side].length;
      $('meta' + side).textContent = s.text || s.name ? `${plural(n, 'line')} · ${s.eol === '\r\n' ? 'CRLF' : 'LF'}${s.text && !s.text.endsWith('\n') ? ' · no final newline' : ''}` : '';
    }
    const t = [st().L.name, st().R.name].filter(Boolean);
    document.title = t.length ? t.join(' ↔ ') + ' — FileComp' : 'FileComp';
  }

  function renderStatus() {
    const s = cmp.stats;
    const parts = [];
    if (!lines.L.length && !lines.R.length) parts.push('Nothing to compare yet');
    else if (!s.hunks) parts.push(s.ws ? `Equal (${plural(s.ws, 'line')} differ only in spaces/case)` : 'The texts are identical');
    else {
      parts.push(`<b>${plural(s.hunks, 'difference')}</b>`);
      if (s.chg) parts.push(`<span class="k chg">${s.chg} changed</span>`);
      if (s.del) parts.push(`<span class="k del">${s.del} only left</span>`);
      if (s.ins) parts.push(`<span class="k ins">${s.ins} only right</span>`);
      if (s.moved) parts.push(`<span class="k mv">${s.moved} moved</span>`);
    }
    $('stDiff').innerHTML = parts.join(' · ');
    $('stHist').textContent = `History: ${plural(hist.size - 1, 'step')}`;
    $('stVer').textContent = 'FileComp v' + APP_VERSION;
    $('diffPos').textContent = cmp.hunks.length ? `${curHunk >= 0 ? curHunk + 1 : '–'} / ${cmp.hunks.length}` : '–';
    $('btnUndo').disabled = !hist.canUndo();
    $('btnRedo').disabled = !hist.canRedo();
    $('btnPrev').disabled = $('btnNext').disabled = !cmp.hunks.length;
    $('btnSwap').disabled = !(st().L.text || st().R.text || st().L.name || st().R.name);
  }

  function renderCtx() {
    const bar = $('ctxbar');
    let h = '';
    if (sel) {
      const { side, a, b } = sel, o = OTHER[side], A = TO_ARROW[o];
      h = `<span class="lbl"><b>${rangeTxt(a, b)}</b> selected on the ${SNAME[side]}</span>` +
        `<button type="button" data-act="sel-copy" title="Replace the lines opposite with the selection (⌥${A})">Copy ${A} ${SNAME[o]}</button>` +
        `<button type="button" data-act="sel-insert" title="Insert the selection on the ${SNAME[o]} after the lines opposite, keep them">Insert ${A} ${SNAME[o]}</button>` +
        `<button type="button" data-act="sel-move" title="Copy to the ${SNAME[o]} and remove here">Move ${A} ${SNAME[o]}</button>` +
        `<span class="sep"></span>` +
        `<button type="button" data-act="sel-up" title="Move the lines up (⌥⇧↑)">↑</button>` +
        `<button type="button" data-act="sel-down" title="Move the lines down (⌥⇧↓)">↓</button>` +
        `<button type="button" data-act="sel-edit" title="Edit the first selected line (Enter)">Edit</button>` +
        `<button type="button" data-act="sel-del" title="Delete the lines (⌫)">Delete</button>` +
        `<button type="button" data-act="sel-clear" title="Clear the selection (Esc)">✕</button>`;
    } else if (curHunk >= 0 && cmp.hunks[curHunk]) {
      const k = cmp.hunks[curHunk];
      const l = k.lb > k.la ? rangeTxt(k.la, k.lb) : 'nothing', r = k.rb > k.ra ? rangeTxt(k.ra, k.rb) : 'nothing';
      h = `<span class="lbl">Difference <b>${curHunk + 1}</b> of ${cmp.hunks.length}: left ${l} · right ${r}</span>` +
        `<button type="button" data-act="hunk-R" title="Make the right side equal to the left here (⌥→)">Copy → right</button>` +
        `<button type="button" data-act="hunk-L" title="Make the left side equal to the right here (⌥←)">Copy ← left</button>` +
        `<span class="sep"></span><span class="lbl">Click line numbers to select lines · double-click text to edit</span>`;
    } else {
      h = `<span class="lbl">Click line numbers to select lines (Shift-click or drag for more) · double-click text to edit · ` +
        `<kbd>⌥↓</kbd> <kbd>⌥↑</kbd> next / previous difference · <kbd>⌥→</kbd> <kbd>⌥←</kbd> copy across · <kbd>⌘Z</kbd> undo</span>`;
    }
    bar.innerHTML = h;
  }

  function opStats(e) {
    const f = (q) => {
      if (!q) return '';
      const d = q.d ? (q.d.match(/\n/g) || []).length : 0, i = q.i ? (q.i.match(/\n/g) || []).length : 0;
      const parts = [];
      if (i) parts.push(`<span class="p">+${i}</span>`);
      if (d) parts.push(`<span class="n">−${d}</span>`);
      if (!parts.length) parts.push('±');
      return parts.join(' ');
    };
    const out = [];
    if (e.L) out.push('L ' + f(e.L));
    if (e.R) out.push('R ' + f(e.R));
    return out.join(' · ');
  }

  function renderHistory() {
    const path = hist.pathSet();
    const ents = hist.entries;
    const from = Math.max(0, ents.length - histLimit);
    const out = [];
    for (let k = ents.length - 1; k >= from; k--) {
      const e = ents[k];
      const d = new Date(e.t);
      const tm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const cls = (e.id === hist.cur ? 'cur' : '') + (path.has(e.id) ? '' : ' off');
      out.push(`<li class="${cls}" data-id="${e.id}" title="${esc(d.toLocaleString())}"><span class="tm">${tm}</span><span class="d">${esc(e.desc)}</span>` +
        (e.L || e.R ? `<span class="st">${opStats(e)}</span>` : '') + '</li>');
    }
    if (from > 0) out.push(`<li class="more" data-more="1">Show ${Math.min(HIST_PAGE, from)} older steps…</li>`);
    $('histList').innerHTML = out.join('');
    $('histCount').textContent = `(${plural(ents.length - 1, 'step')})`;
    $('btnSaveHist').disabled = ents.length <= 1;
  }

  // prehľadová lišta: poloha rozdielov podľa skutočnej výšky obsahu
  function renderMap() {
    const map = $('map'), g = $('grid'), n = cmp.rows.length;
    if (!n) { map.innerHTML = ''; return; }
    const total = Math.max(g.scrollHeight, g.clientHeight) || 1;
    // Poloha prvku v mriežke [hore, dole] od začiatku obsahu. Bloky .blk majú content-visibility,
    // takže sú pre riadky offsetParent (offsetTop je od začiatku bloku) – meria sa preto cez
    // getBoundingClientRect. Bloky mimo obrazovky prehliadač nevykresľuje; tam sa poloha
    // odhadne z polohy a výšky bloku podľa poradia prvku v bloku.
    const g0 = g.getBoundingClientRect().top - g.scrollTop;
    const span = (el) => {
      const blk = el.parentElement;
      const skipped = el.checkVisibility ? !el.checkVisibility({ contentVisibilityAuto: true }) : !el.offsetHeight;
      if (skipped && blk && blk.classList.contains('blk')) {
        const br = blk.getBoundingClientRect(), kids = blk.children;
        const k = Array.prototype.indexOf.call(kids, el), hk = br.height / kids.length;
        return [br.top - g0 + k * hk, br.top - g0 + (k + 1) * hk];
      }
      const r = el.getBoundingClientRect();
      return [r.top - g0, r.bottom - g0];
    };
    const pos = (i, end) => {
      const el = rowEl(i);
      if (el) return span(el)[end ? 1 : 0];
      const f = [...g.querySelectorAll('.fold')].filter((b) => +b.dataset.fold <= i).pop();
      return f ? span(f)[end ? 1 : 0] : ((i + (end ? 1 : 0)) / n) * total;
    };
    const out = [];
    for (const h of cmp.hunks) {
      const rows = cmp.rows.slice(h.r0, h.r1 + 1);
      const kind = rows.some((r) => r.mv >= 0) ? 'mv' : rows.some((r) => r.t === 'chg') || (rows.some((r) => r.t === 'del') && rows.some((r) => r.t === 'ins')) ? 'chg' : rows[0].t;
      const top = pos(h.r0), bottom = Math.max(pos(h.r1, true), top);
      out.push(`<i class="${kind}" style="top:${(top / total) * 100}%;height:${((bottom - top) / total) * 100}%"></i>`);
    }
    out.push('<div class="view" id="mapView"></div>');
    map.innerHTML = out.join('');
    updateMapView();
  }
  function updateMapView() {
    const g = $('grid'), v = $('mapView');
    if (!v || !g.scrollHeight) return;
    v.style.top = (g.scrollTop / g.scrollHeight) * 100 + '%';
    v.style.height = Math.max(1, (g.clientHeight / g.scrollHeight) * 100) + '%';
  }

  function render() {
    recompute();
    renderGrid();
    renderHeads();
    renderStatus();
    renderCtx();
    renderHistory();
    renderMap();
  }

  // len zmena označenia aktuálneho rozdielu (bez prepočtu)
  function markCurrent() {
    document.querySelectorAll('#grid .row.cur').forEach((el) => el.classList.remove('cur'));
    const h = cmp.hunks[curHunk];
    if (h) for (let i = h.r0; i <= h.r1; i++) { const el = rowEl(i); if (el) el.classList.add('cur'); }
    renderStatus();
  }

  const rowEl = (i) => document.querySelector(`#grid .row[data-r="${i}"]`);

  function scrollToRow(i, flash) {
    let el = rowEl(i);
    if (!el && opts.onlyDiff) {
      const f = [...document.querySelectorAll('#grid .fold')].filter((b) => +b.dataset.fold <= i).pop();
      if (f) { expanded.add(+f.dataset.fold); renderGrid(); el = rowEl(i); }
    }
    if (!el) return;
    el.scrollIntoView({ block: flash === null ? 'nearest' : 'center' });
    if (flash) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  }

  function gotoHunk(dir) {
    const n = cmp.hunks.length;
    if (!n) return;
    if (curHunk < 0) {
      // od miesta, kde je práve zobrazenie
      const g = $('grid'), top = g.getBoundingClientRect().top;
      const vis = [...g.querySelectorAll('.row')].find((el) => el.getBoundingClientRect().bottom > top);
      const r = vis ? +vis.dataset.r : 0;
      curHunk = dir > 0 ? cmp.hunks.findIndex((h) => h.r0 >= r) : (() => { let k = -1; cmp.hunks.forEach((h, i) => { if (h.r0 < r) k = i; }); return k; })();
      if (curHunk < 0) curHunk = dir > 0 ? 0 : n - 1;
    } else {
      curHunk = Math.min(n - 1, Math.max(0, curHunk + dir));
    }
    sel = null;
    renderGrid(); renderCtx(); renderStatus();
    scrollToRow(cmp.hunks[curHunk].r0, false);
  }

  function copyCurrent(to) {
    if (sel) {
      if (sel.side === to) { toast('The selection is already on the ' + SNAME[to]); return; }
      copySel('replace');
    } else if (curHunk >= 0) copyHunk(curHunk, to);
    else toast('Select lines or a difference first');
  }

  // ---------- výber riadkov myšou ----------
  function setSel(side, a, b) {
    sel = { side, a: Math.min(a, b), b: Math.max(a, b) + 1 };
    renderSelOnly();
  }
  function renderSelOnly() {
    document.querySelectorAll('#grid .row.selL, #grid .row.selR').forEach((el) => el.classList.remove('selL', 'selR'));
    const sr = selRows();
    if (sr) for (let i = sr[0]; i <= sr[1]; i++) { const el = rowEl(i); if (el) el.classList.add('sel' + sel.side); }
    renderCtx();
  }

  let dragSel = false;
  $('grid').addEventListener('mousedown', (e) => {
    const ln = e.target.closest('.ln');
    if (!ln || e.button !== 0) return;
    const row = cmp.rows[+ln.parentElement.dataset.r], side = ln.dataset.s;
    const li = side === 'L' ? row.l : row.r;
    if (li < 0) return;
    e.preventDefault();
    if (editing) finishEdit(true);
    if (e.shiftKey && sel && sel.side === side) {
      const a0 = anchor && anchor.side === side ? anchor.line : sel.a;
      setSel(side, a0, li);
    } else if (sel && sel.side === side && sel.a === li && sel.b === li + 1 && !e.shiftKey) {
      sel = null; anchor = null; renderSelOnly(); return;
    } else {
      anchor = { side, line: li };
      setSel(side, li, li);
    }
    dragSel = true;
  });
  $('grid').addEventListener('mouseover', (e) => {
    if (!dragSel || !anchor) return;
    const ln = e.target.closest('.ln');
    if (!ln || ln.dataset.s !== anchor.side) return;
    const row = cmp.rows[+ln.parentElement.dataset.r];
    const li = anchor.side === 'L' ? row.l : row.r;
    if (li >= 0) setSel(anchor.side, anchor.line, li);
  });
  window.addEventListener('mouseup', () => { dragSel = false; });

  $('grid').addEventListener('click', (e) => {
    const cp = e.target.closest('.cp');
    if (cp) { copyHunk(+cp.dataset.h, cp.dataset.cp); return; }
    const mt = e.target.closest('.mvtag');
    if (mt) {
      const [side, li] = mt.dataset.go.split(':');
      scrollToRow(rowOf[side][+li], true);
      return;
    }
    const fold = e.target.closest('.fold');
    if (fold) { expanded.add(+fold.dataset.fold); renderGrid(); return; }
    const tx = e.target.closest('.tx');
    if (tx && !editing) {
      const r = cmp.rows[+tx.parentElement.dataset.r];
      if (r && r.h >= 0 && r.h !== curHunk && !window.getSelection().toString()) {
        curHunk = r.h;
        if (sel) { sel = null; renderSelOnly(); }
        markCurrent(); renderCtx();
      }
    }
  });
  $('grid').addEventListener('dblclick', (e) => {
    const tx = e.target.closest('.tx');
    if (!tx || e.target.closest('.line-edit, .mvtag')) return;
    window.getSelection().removeAllRanges();
    startEdit(tx.dataset.s, +tx.parentElement.dataset.r);
  });
  $('grid').addEventListener('scroll', updateMapView, { passive: true });
  // keď prehliadač vykreslí blok, ktorý predtým preskočil, zmení sa jeho výška – prepočítať lištu
  let mapTimer = 0;
  $('grid').addEventListener('contentvisibilityautostatechange', () => { clearTimeout(mapTimer); mapTimer = setTimeout(renderMap, 200); }, true);
  let resizeTimer = 0;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(renderMap, 150); });

  $('map').addEventListener('click', (e) => {
    const m = $('map'), g = $('grid');
    const f = (e.clientY - m.getBoundingClientRect().top) / m.clientHeight;
    g.scrollTop = f * g.scrollHeight - g.clientHeight / 2;
  });

  $('ctxbar').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const a = b.dataset.act;
    if (a === 'sel-copy') copySel('replace');
    else if (a === 'sel-insert') copySel('insert');
    else if (a === 'sel-move') copySel('move');
    else if (a === 'sel-up') moveSel(-1);
    else if (a === 'sel-down') moveSel(1);
    else if (a === 'sel-del') deleteSel();
    else if (a === 'sel-edit') startEdit(sel.side, rowOf[sel.side][sel.a]);
    else if (a === 'sel-clear') { sel = null; anchor = null; renderSelOnly(); }
    else if (a === 'hunk-R') copyHunk(curHunk, 'R');
    else if (a === 'hunk-L') copyHunk(curHunk, 'L');
  });

  for (const side of ['L', 'R']) {
    $('head' + side).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      if (b.dataset.act === 'open') openSide(side);
      else if (b.dataset.act === 'save') saveSide(side);
      else if (b.dataset.act === 'edit') openEditDialog(side);
    });
    $('file' + side).addEventListener('change', async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (f) await loadIntoSide(side, f.name, await f.text());
    });
  }

  $('histList').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    if (li.dataset.more) { histLimit += HIST_PAGE; renderHistory(); return; }
    gotoStep(+li.dataset.id);
  });

  // ---------- pretiahnutie súborov na panel ----------
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const sideAt = (x) => {
    const r = $('grid').getBoundingClientRect();
    return x < r.left + r.width / 2 ? 'L' : 'R';
  };
  const showDrop = (side) => {
    $('dropL').hidden = $('dropR').hidden = side === null;
    $('dropL').classList.toggle('on', side === 'L');
    $('dropR').classList.toggle('on', side === 'R');
  };
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; showDrop(sideAt(e.clientX)); } });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; showDrop(null); } });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    showDrop(sideAt(e.clientX));
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0; showDrop(null);
    const files = [...e.dataTransfer.files];
    const items = [...(e.dataTransfer.items || [])];
    // handle pre uloženie na pôvodné miesto (len prehliadače s File System Access API)
    const hs = await Promise.all(items.map((it) => (it.kind === 'file' && it.getAsFileSystemHandle ? it.getAsFileSystemHandle().catch(() => null) : null)));
    const fh = (k) => (hs[k] && hs[k].kind === 'file' ? hs[k] : null);
    if (files.length >= 2) {
      await loadIntoSide('L', files[0].name, await files[0].text(), fh(0));
      await loadIntoSide('R', files[1].name, await files[1].text(), fh(1));
    } else if (files.length === 1) {
      await loadIntoSide(sideAt(e.clientX), files[0].name, await files[0].text(), fh(0));
    }
  });

  // ---------- klávesnica ----------
  document.addEventListener('keydown', (e) => {
    if (!$('dlg').hidden || !$('editDlg').hidden) {
      if (!$('editDlg').hidden && e.key === 'Escape') closeEditDialog(false);
      if (!$('editDlg').hidden && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); closeEditDialog(true); }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    const inField = e.target instanceof Element && !!e.target.closest('input, textarea');
    if (mod && k === 's') { e.preventDefault(); saveAll(); return; }
    if (inField) return;
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod) return;
    if (e.altKey && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveSel(e.key === 'ArrowUp' ? -1 : 1); return; }
    if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); gotoHunk(1); return; }
    if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); gotoHunk(-1); return; }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); copyCurrent('R'); return; }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); copyCurrent('L'); return; }
    if (sel && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); deleteSel(); return; }
    if (sel && e.key === 'Enter') { e.preventDefault(); startEdit(sel.side, rowOf[sel.side][sel.a]); return; }
    if (e.key === 'Escape') { sel = null; anchor = null; renderSelOnly(); }
  });

  // ---------- tlačidlá ----------
  $('btnUndo').onclick = undo;
  $('btnRedo').onclick = redo;
  $('btnPrev').onclick = () => gotoHunk(-1);
  $('btnNext').onclick = () => gotoHunk(1);
  $('btnSwap').onclick = swapSides;
  $('btnNew').onclick = newComparison;
  $('btnExample').onclick = $('btnExample2').onclick = loadExample;
  $('btnSaveHist').onclick = saveHistory;
  $('btnOpenHist').onclick = () => $('fileHist').click();
  $('fileHist').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) await openHistoryText(f.name, await f.text());
  };
  $('editApply').onclick = () => closeEditDialog(true);
  $('editCancel').onclick = () => closeEditDialog(false);

  const toggles = { optWs: 'ignoreWs', optCase: 'ignoreCase', optOnly: 'onlyDiff', optHist: 'showHist' };
  function applyOpts() {
    for (const [id, k] of Object.entries(toggles)) $(id).setAttribute('aria-pressed', String(!!opts[k]));
    $('layout').classList.toggle('hist-hidden', !opts.showHist);
    $('optCtx').hidden = !opts.onlyDiff;
    $('optCtx').value = String(CTX_CHOICES.includes(opts.ctx) ? opts.ctx : 0);
    localStorage.setItem(OPTS_KEY, JSON.stringify(opts));
  }
  for (const [id, k] of Object.entries(toggles)) {
    $(id).onclick = () => {
      opts[k] = !opts[k];
      applyOpts();
      if (k !== 'showHist') { curHunk = -1; expanded = new Set(); render(); }
    };
  }
  $('optCtx').onchange = () => {
    opts.ctx = +$('optCtx').value;
    applyOpts();
    expanded = new Set(); render();
  };

  // ---------- dialóg a hlásenia ----------
  function ask(msg, o) {
    o = o || {};
    return new Promise((resolve) => {
      $('dlgMsg').textContent = msg;
      $('dlgYes').textContent = o.yes || 'Continue';
      $('dlgNo').hidden = !!o.noCancel;
      $('dlgAlt').hidden = !o.alt;
      $('dlgAlt').textContent = o.alt || '';
      $('dlg').hidden = false;
      $('dlgYes').focus();
      const done = (v) => { $('dlg').hidden = true; $('dlgYes').onclick = $('dlgNo').onclick = $('dlgAlt').onclick = null; resolve(v); };
      $('dlgYes').onclick = () => done(true);
      $('dlgNo').onclick = () => done(false);
      $('dlgAlt').onclick = () => done('alt');
    });
  }
  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ---------- priebežné ukladanie relácie (IndexedDB) ----------
  const DB = {
    p: null,
    db() {
      return this.p || (this.p = new Promise((res, rej) => {
        const r = indexedDB.open('filecomp', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      }));
    },
    async get(k) {
      const db = await this.db();
      return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    },
    async set(k, v) {
      const db = await this.db();
      return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
    },
  };
  let persistTimer = 0;
  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(async () => {
      const data = { v: 1, hist: hist.toJSON(), state: hist.state, saved: [...savedByName], curHunk, t: Date.now() };
      try {
        try { await DB.set('session', Object.assign({ handles: [...handles] }, data)); }
        catch (e) { await DB.set('session', data); }   // handle sa niekde nedá uložiť
        $('stInfo').textContent = 'All changes kept';
      } catch (e) { $('stInfo').textContent = 'Could not keep the session: ' + e.message; }
    }, 250);
  }

  async function restore() {
    try {
      const s = await DB.get('session');
      if (!s || !s.hist) return false;
      hist = FH.fromJSON(s.hist, s.state);
      savedByName = new Map(s.saved || []);
      handles = new Map(s.handles || []);
      curHunk = Number.isInteger(s.curHunk) ? s.curHunk : -1;
      return true;
    } catch (e) {
      toast('The previous session could not be restored: ' + e.message);
      return false;
    }
  }

  window.addEventListener('beforeunload', (e) => {
    if (editing) finishEdit(true);
    if (['L', 'R'].some((s) => dirty(s) && st()[s].text)) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------- ukážka ----------
  async function loadExample() {
    if (hist.size > 1 && !(await ask('Load the example? It is added to the history as two new steps, nothing is lost.', { yes: 'Load' }))) return;
    const a = `# Shopping list
Milk 2 l
Bread
Eggs (10)
Butter

## Garden
Tomato seeds
Watering can
Gloves

## Notes
Pay the electricity bill before Friday.
Call grandma on Sunday.
The car needs new tyres before winter.
`;
    const b = `# Shopping list
Milk 1 l
Bread
Butter
Cheese

## Notes
Pay the electricity bill before Monday.
The car needs new winter tyres.
Call grandma on Sunday.

## Garden
Tomato seeds
Watering can
Gloves
`;
    const s = st();
    hist.commit({ L: { text: a, name: 'list_v1.txt', eol: '\n' }, R: s.R }, 'open', 'Opened list_v1.txt (left) – example');
    hist.commit({ L: hist.state.L, R: { text: b, name: 'list_v2.txt', eol: '\n' } }, 'open', 'Opened list_v2.txt (right) – example');
    savedByName.set('list_v1.txt', a); savedByName.set('list_v2.txt', b);
    sel = null; curHunk = 0;
    changed();
  }

  // ---------- štart ----------
  applyOpts();
  restore().then(() => {
    render();
    if (curHunk >= 0) markCurrent();
  });
  window.FileComp = { get history() { return hist; }, get compare() { return cmp; }, render };
})();
