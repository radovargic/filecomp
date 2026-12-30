# FileComp

Side-by-side comparison of two text files with a full, never-lost history of every change you make.
A static web page – no libraries, no build step, no server code.

Live: https://radovargic.github.io/filecomp/

## Start

- Online: https://radovargic.github.io/filecomp/ (everything stays in your browser; files are not uploaded anywhere).
- Double-click `FileComp.command` – it starts a small local web server on `http://127.0.0.1:8790/` and opens it in the browser.
  The port is fixed so the browser finds your unfinished comparison next time.
- Or serve the folder with any static web server (e.g. `python3 -m http.server`) and open `index.html`.

## What it does

- **Two panels** (left / right). Drop a file on the left or right half of the window, drop two files at once,
  use *Open…* in a panel header, or paste text with *Edit text…*.
- **Comparison by lines** (Myers diff). Within each block of differences similar lines are paired and shown
  side by side with the changed words highlighted; lines that are only on one side get a hatched gap opposite.
- **Moved text** is detected: a block that disappeared in one place and appeared elsewhere is purple and has a
  tag with the matching line number – click it to jump there. Moved lines that were also edited show the edits.
- **Navigation**: ▲ ▼ or ⌥↑ / ⌥↓ go to the previous / next difference; the strip on the right shows all differences.
- **Options**: ignore spaces, ignore case, only differences (equal lines folded, click to unfold; optionally keep 1, 3 or 5 lines of context around each difference).

## Changing the texts

| Action | How |
|---|---|
| Copy a block of differences across | `→` / `←` buttons between the panels, or ⌥→ / ⌥← for the current difference |
| Select lines | click line numbers; Shift-click or drag for a range |
| Copy / insert / move the selection to the other side | buttons in the bar above the panels (*Copy*, *Insert*, *Move*), or ⌥→ / ⌥← |
| Move lines up / down within a side | ↑ ↓ buttons, ⌥⇧↑ / ⌥⇧↓ |
| Delete lines | *Delete* or ⌫ |
| Edit a line | double-click its text (Enter = done, Shift+Enter = new line, Esc = cancel); double-click a hatched gap to type new lines there |
| Edit / paste a whole side | *Edit text…* in the panel header |
| Swap sides | *⇄ Swap* |
| Save a side | *Save* in the panel header, ⌘S saves every changed side |

## History

- Every change is one step in the *History* panel: undo ⌘Z, redo ⇧⌘Z, or click any step to return to it.
- Nothing is lost: when you go back and change something, the steps you went back from stay in the list (grey)
  and you can still return to them – the history is a tree.
- The whole session (both texts, file names and the history) is kept in the browser (IndexedDB) after every step,
  so closing the tab or the browser does not lose anything. *New* starts over.
- *Save history* writes the full history as a `.fchist` file (JSON); *Open history…* or dropping a `.fchist`
  file continues exactly where it ended.

## Saving files

- In Chrome / Edge (File System Access API) *Save* writes back to the original file (the browser asks for permission once).
- Elsewhere (e.g. Safari) *Save* downloads the file with its original name.
- Line endings (LF / CRLF) are kept as in the original file.

## Files

- `index.html`, `style.css`
- `js/diff.js` – `FcDiff`: line diff, pairing of similar lines, moved blocks, word-level changes
- `js/history.js` – `FcHistory`: history tree of changes, `.fchist` format
- `js/app.js` – user interface
- `tests/` – `node tests/test_diff.js`, `node tests/test_history.js`

### `.fchist` format (version 1)

```json
{ "format": "filecomp-history", "version": 1, "app": "FileComp 1.0", "saved": "…",
  "files": { "L": "a.txt", "R": "b.txt" }, "cur": 12,
  "entries": [ { "id": 0, "parent": -1, "t": 1765700000000, "op": "start", "desc": "Start" },
               { "id": 1, "parent": 0, "t": …, "op": "open", "desc": "Opened a.txt (left)",
                 "L": { "p": 0, "d": "", "i": "…text…" }, "meta": { "L": { "name": ["", "a.txt"] } } } ] }
```

Each step stores only what changed: per side a replacement `{p, d, i}` (position, deleted, inserted),
changed file name / line endings in `meta`, or `"swap": true`. Any state is rebuilt by walking the tree.

## macOS app

The same app in a native window (Swift + WKWebView), offline, for macOS 12 or newer (Apple Silicon and Intel).
Get the DMG from [Releases](../../releases/latest); first-launch steps are in its `README.txt`.

- Open one or two files with *File → Open…*, from Finder (*Open With → FileComp*) or by dropping them on the window; `.fchist` files open by double-click.
- *Save* (⌘S) writes to the original file. After the app is restarted, the first save asks for the location, starting in the original folder.

Build: `macos/build_dmg.sh` (settings in `macos/app.conf`, needs the Xcode Command Line Tools).

## Install and offline use

The web version is a PWA. In Chrome on Android, open the menu ⋮ → **Add to Home screen** → **Install**. After the first visit it also works without a connection.
Files available offline are listed in `sw.js`; add any new app file there.
