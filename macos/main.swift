// Natívny macOS obal webovej aplikácie: okno s WKWebView, ktoré zobrazuje súbory z balíka
// (Contents/Resources/web) cez schému webapp://app/…, menu, dialógy, ukladanie a otváranie súborov.
// Rovnaký súbor používa viac aplikácií; čím sa líšia, je v app.conf (build_dmg.sh to zapíše do Info.plist).

import Cocoa
import UniformTypeIdentifiers
import WebKit

func info(_ key: String) -> String { (Bundle.main.infoDictionary?[key] as? String) ?? "" }
let appName = info("CFBundleName")
let homeURL = info("WebAppHome")
let isSlovak = info("WebAppLang") == "sk"
let handlesDocs = info("WebAppDocuments") == "yes"   // FileComp: otváranie súborov z Findera a uloženie na pôvodné miesto

func L(_ en: String, _ sk: String) -> String { isSlovak ? sk : en }

// MARK: - Webové súbory z balíka

final class SchemeHandler: NSObject, WKURLSchemeHandler {
    let root: URL
    init(root: URL) { self.root = root.standardizedFileURL }

    static let mime = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
                       "webmanifest": "application/manifest+json", "png": "image/png", "svg": "image/svg+xml", "txt": "text/plain; charset=utf-8"]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let path = (url.path.isEmpty || url.path == "/") ? "/index.html" : url.path
        let file = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist)); return
        }
        let type = SchemeHandler.mime[file.pathExtension.lowercased()] ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                        headerFields: ["Content-Type": type, "Cache-Control": "no-cache"])!)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

// MARK: - Skript vložený do stránky

let bootScript = """
(() => {
  const call = (cmd, args) => window.webkit.messageHandlers.webapp.postMessage(Object.assign({ cmd }, args));
  // hry podľa toho nezobrazia tip na inštaláciu a vypíšu verziu ako aplikáciu
  Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
  if (!navigator.clipboard) Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text) => call('copy', { text: String(text) }) } });
  if (!\(handlesDocs)) return;

  // File System Access API nad skutočnými súbormi: Uložiť zapíše do otvoreného súboru
  const toB64 = async (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  class NativeFileHandle {
    constructor(path) { this.kind = 'file'; this.path = path; this.name = path.split('/').pop().normalize('NFC'); }
    async getFile() {
      const bytes = Uint8Array.from(atob(await call('read', { path: this.path })), (c) => c.charCodeAt(0));
      return new File([bytes], this.name);
    }
    async createWritable() {
      const parts = [], path = this.path;
      return { write: async (d) => { parts.push(d); }, close: async () => { await call('write', { path, data: await toB64(new Blob(parts)) }); } };
    }
  }
  window.showOpenFilePicker = async (o) => {
    const paths = await call('pick', { multiple: !!(o && o.multiple) });
    if (!paths.length) throw new DOMException('cancelled', 'AbortError');
    return paths.map((p) => new NativeFileHandle(p));
  };
  // súbory z Findera a pretiahnuté do okna: stránka ich dostane ako drop aj s možnosťou uloženia
  window.__openPaths = async (paths, x) => {
    const hs = paths.map((p) => new NativeFileHandle(p));
    const files = await Promise.all(hs.map((h) => h.getFile()));
    const ev = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clientX', { value: x });
    Object.defineProperty(ev, 'dataTransfer', { value: { types: ['Files'], files, items: hs.map((h) => ({ kind: 'file', getAsFileSystemHandle: async () => h })) } });
    window.dispatchEvent(ev);
  };
})();
"""

// MARK: - WebView: pretiahnutie súborov s cestou na disku

final class AppWebView: WKWebView {
    var onDrop: (([String], CGFloat) -> Void)?
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if handlesDocs {
            let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
            let files = urls.filter { !$0.hasDirectoryPath }.map { $0.path }
            if !files.isEmpty {
                onDrop?(files, convert(sender.draggingLocation, from: nil).x / pageZoom)
                return true
            }
        }
        return super.performDragOperation(sender)
    }
}

// MARK: - Aplikácia

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
                         WKDownloadDelegate, WKScriptMessageHandlerWithReply {
    var window: NSWindow!
    var webView: AppWebView!
    var pageReady = false
    var pendingOpen: [String] = []
    var granted = Set<String>()                                  // stránka smie čítať a písať len súbory, ktoré vybral používateľ
    var downloads: [ObjectIdentifier: (tmp: URL, name: String)] = [:]
    var terminating = false

    func applicationWillFinishLaunching(_ n: Notification) { buildMenu() }

    func applicationDidFinishLaunching(_ n: Notification) {
        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(SchemeHandler(root: Bundle.main.resourceURL!.appendingPathComponent("web")), forURLScheme: "webapp")
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "webapp")
        cfg.userContentController.addUserScript(WKUserScript(source: bootScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView = AppWebView(frame: .zero, configuration: cfg)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.onDrop = { [weak self] p, x in self?.openPaths(p, x: x) }
        let zoom = UserDefaults.standard.double(forKey: "pageZoom")
        if zoom >= 0.5 && zoom <= 3 { webView.pageZoom = zoom }

        let w = Double(info("WebAppWidth")) ?? 1100, h = Double(info("WebAppHeight")) ?? 800
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: w, height: h),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.title = appName
        window.contentView = webView
        window.delegate = self
        window.minSize = NSSize(width: 380, height: 420)
        if let s = NSScreen.main?.visibleFrame { window.setContentSize(NSSize(width: min(w, s.width), height: min(h, s.height - 30))) }
        window.center()
        window.setFrameAutosaveName("Main")
        window.makeKeyAndOrderFront(nil)
        webView.load(URLRequest(url: URL(string: "webapp://app/index.html")!))
        NSApp.activate(ignoringOtherApps: true)
    }

    // ---------- súbory z Findera ----------
    func application(_ application: NSApplication, open urls: [URL]) {
        openPaths(urls.filter { $0.isFileURL }.map { $0.path }, x: nil)
    }

    func openPaths(_ paths: [String], x: CGFloat?) {
        guard handlesDocs, !paths.isEmpty else { return }
        granted.formUnion(paths)
        paths.forEach { remember($0); NSDocumentController.shared.noteNewRecentDocumentURL(URL(fileURLWithPath: $0)) }
        guard pageReady else { pendingOpen += paths; return }
        // bez polohy myši: jeden súbor ide na prvú prázdnu stranu (vľavo, potom vpravo)
        let js = """
        let pos = x;
        if (pos < 0) { const f = window.FileComp && window.FileComp.history.state; pos = f && f.L.name && !f.R.name ? innerWidth - 60 : 60; }
        await window.__openPaths(paths, pos);
        """
        webView.callAsyncJavaScript(js, arguments: ["paths": paths, "x": Double(x ?? -1)], in: nil, in: .page) { r in
            if case .failure(let e) = r { self.showError(e) }
        }
    }

    // priečinok pôvodného súboru sa ponúkne pri ukladaní aj po reštarte
    func remember(_ path: String) {
        var d = UserDefaults.standard.dictionary(forKey: "folders") as? [String: String] ?? [:]
        if d.count > 200 { d.removeAll() }
        let u = URL(fileURLWithPath: path)
        d[u.lastPathComponent.precomposedStringWithCanonicalMapping] = u.deletingLastPathComponent().path
        UserDefaults.standard.set(d, forKey: "folders")
    }

    func showError(_ e: Error) {
        let a = NSAlert()
        a.alertStyle = .warning
        a.messageText = L("The operation failed.", "Operácia sa nepodarila.")
        a.informativeText = e.localizedDescription
        a.beginSheetModal(for: window)
    }

    // ---------- volania zo stránky ----------
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard let a = m.body as? [String: Any], let cmd = a["cmd"] as? String else { reply(nil, "bad message"); return }
        let path = a["path"] as? String ?? ""
        switch cmd {
        case "copy":
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(a["text"] as? String ?? "", forType: .string)
            reply(true, nil)
        case "pick":
            let p = NSOpenPanel()
            p.allowsMultipleSelection = a["multiple"] as? Bool ?? false
            p.beginSheetModal(for: window) { r in
                let paths = r == .OK ? p.urls.map { $0.path } : []
                self.granted.formUnion(paths); paths.forEach(self.remember)
                reply(paths, nil)
            }
        case "read":
            guard granted.contains(path) else { reply(nil, "not allowed"); return }
            do { reply(try Data(contentsOf: URL(fileURLWithPath: path)).base64EncodedString(), nil) } catch { reply(nil, error.localizedDescription) }
        case "write":
            guard granted.contains(path), let d = Data(base64Encoded: a["data"] as? String ?? "!") else { reply(nil, "not allowed"); return }
            do { try d.write(to: URL(fileURLWithPath: path), options: .atomic); reply(true, nil) } catch { reply(nil, error.localizedDescription) }
        default: reply(nil, "unknown command")
        }
    }

    // ---------- navigácia, odkazy a sťahovanie ----------
    func webView(_ w: WKWebView, didFinish navigation: WKNavigation!) {
        pageReady = true
        let p = pendingOpen; pendingOpen = []
        // stránka si najprv obnoví poslednú reláciu
        if !p.isEmpty { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { self.openPaths(p, x: nil) } }
        #if SELFTEST
        selfTest()
        #endif
    }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { pageReady = false; w.reload() }

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = a.request.url else { decisionHandler(.cancel); return }
        if a.shouldPerformDownload { decisionHandler(.download); return }
        switch url.scheme ?? "" {
        case "webapp", "blob", "about", "data": decisionHandler(.allow)
        case "http", "https", "mailto": NSWorkspace.shared.open(url); decisionHandler(.cancel)
        default: decisionHandler(.cancel)
        }
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url, ["http", "https", "mailto"].contains(u.scheme ?? "") { NSWorkspace.shared.open(u) }
        return nil
    }
    func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }

    // Najprv do dočasného súboru, potom dialóg: stránka smie medzitým zrušiť blob adresu.
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        downloads[ObjectIdentifier(d)] = (tmp, name)
        completionHandler(tmp)
    }
    func downloadDidFinish(_ d: WKDownload) {
        guard let (tmp, name) = downloads.removeValue(forKey: ObjectIdentifier(d)) else { return }
        #if SELFTEST
        selfTestDownload = [name, (try? String(contentsOf: tmp, encoding: .utf8)) ?? "?"]
        try? FileManager.default.removeItem(at: tmp)
        #else
        let p = NSSavePanel()
        p.nameFieldStringValue = name
        if let dir = (UserDefaults.standard.dictionary(forKey: "folders") as? [String: String])?[name.precomposedStringWithCanonicalMapping] {
            p.directoryURL = URL(fileURLWithPath: dir, isDirectory: true)
        }
        p.beginSheetModal(for: window) { r in
            defer { try? FileManager.default.removeItem(at: tmp) }
            guard r == .OK, let to = p.url else { return }
            do { try Data(contentsOf: tmp).write(to: to, options: .atomic); self.remember(to.path) } catch { self.showError(error) }
        }
        #endif
    }
    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(d)); showError(e)
    }

    // ---------- dialógy stránky ----------
    func webView(_ w: WKWebView, runOpenPanelWith q: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = q.allowsMultipleSelection
        p.canChooseDirectories = q.allowsDirectories
        p.beginSheetModal(for: window) { r in completionHandler(r == .OK ? p.urls : nil) }
    }
    func alert(_ msg: String, cancel: Bool) -> NSAlert {
        let a = NSAlert()
        a.messageText = msg
        a.addButton(withTitle: "OK")
        if cancel { a.addButton(withTitle: L("Cancel", "Zrušiť")) }
        return a
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        alert(m, cancel: false).beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        alert(m, cancel: true).beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }
    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt m: String, defaultText t: String?, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = alert(m, cancel: true), field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.stringValue = t ?? ""
        a.accessoryView = field
        a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    // ---------- ukončenie: stránka stihne uložiť poslednú zmenu ----------
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows v: Bool) -> Bool { window?.makeKeyAndOrderFront(nil); return true }
    func windowShouldClose(_ s: NSWindow) -> Bool { NSApp.terminate(nil); return false }
    func applicationShouldTerminate(_ s: NSApplication) -> NSApplication.TerminateReply {
        if terminating || !pageReady { return .terminateNow }
        terminating = true
        var replied = false
        let done = { if !replied { replied = true; NSApp.reply(toApplicationShouldTerminate: true) } }
        let js = "window.dispatchEvent(new Event('beforeunload', { cancelable: true })); window.dispatchEvent(new Event('pagehide')); await new Promise((r) => setTimeout(r, 450));"
        webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { _ in done() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { done() }
        return .terminateLater
    }

    // ---------- menu ----------
    // Späť/Znova a Uložiť vybavuje stránka vlastnými skratkami, menu jej ich len pošle.
    func sendKey(_ key: String, shift: Bool = false) {
        let js = """
        const el = document.activeElement || document.body, text = el.matches('textarea, input:not([type=button]):not([type=checkbox]), [contenteditable]');
        if (key === 'z' && text) document.execCommand(shift ? 'redo' : 'undo');
        else el.dispatchEvent(new KeyboardEvent('keydown', { key: shift ? key.toUpperCase() : key, code: 'Key' + key.toUpperCase(), metaKey: true, shiftKey: shift, bubbles: true, cancelable: true }));
        """
        webView.callAsyncJavaScript(js, arguments: ["key": key, "shift": shift], in: nil, in: .page, completionHandler: nil)
    }
    @objc func menuUndo(_ s: Any?) { sendKey("z") }
    @objc func menuRedo(_ s: Any?) { sendKey("z", shift: true) }
    @objc func menuSave(_ s: Any?) { sendKey("s") }
    @objc func menuOpen(_ s: Any?) {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = true
        p.message = "Choose one file, or two files to compare"
        p.beginSheetModal(for: window) { r in if r == .OK { self.openPaths(p.urls.map { $0.path }, x: nil) } }
    }
    func setZoom(_ z: CGFloat) { webView.pageZoom = max(0.5, min(3, z)); UserDefaults.standard.set(Double(webView.pageZoom), forKey: "pageZoom") }
    @objc func menuZoomIn(_ s: Any?) { setZoom(webView.pageZoom * 1.1) }
    @objc func menuZoomOut(_ s: Any?) { setZoom(webView.pageZoom / 1.1) }
    @objc func menuZoomReset(_ s: Any?) { setZoom(1) }
    @objc func menuHome(_ s: Any?) { if let u = URL(string: homeURL) { NSWorkspace.shared.open(u) } }

    func buildMenu() {
        let main = NSMenu()
        func item(_ t: String, _ a: Selector, _ k: String = "", _ m: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.keyEquivalentModifierMask = m; return i
        }
        @discardableResult func sub(_ t: String, _ items: [NSMenuItem]) -> NSMenu {
            let m = NSMenu(title: t); items.forEach { m.addItem($0) }
            let i = NSMenuItem(title: t, action: nil, keyEquivalent: ""); i.submenu = m; main.addItem(i); return m
        }
        sub(appName, [
            item(L("About \(appName)", "O aplikácii"), #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
            item(L("Hide \(appName)", "Skryť"), #selector(NSApplication.hide(_:)), "h"),
            item(L("Hide Others", "Skryť ostatné"), #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item(L("Show All", "Zobraziť všetko"), #selector(NSApplication.unhideAllApplications(_:))), .separator(),
            item(L("Quit \(appName)", "Ukončiť"), #selector(NSApplication.terminate(_:)), "q"),
        ])
        var file: [NSMenuItem] = []
        if handlesDocs { file = [item("Open…", #selector(menuOpen(_:)), "o"), item("Save", #selector(menuSave(_:)), "s"), .separator()] }
        sub(L("File", "Súbor"), file + [item(L("Close", "Zavrieť"), #selector(NSWindow.performClose(_:)), "w")])
        sub(L("Edit", "Úpravy"), [
            item(L("Undo", "Späť"), #selector(menuUndo(_:)), "z"), item(L("Redo", "Znova"), #selector(menuRedo(_:)), "z", [.command, .shift]), .separator(),
            item(L("Cut", "Vystrihnúť"), #selector(NSText.cut(_:)), "x"), item(L("Copy", "Kopírovať"), #selector(NSText.copy(_:)), "c"),
            item(L("Paste", "Prilepiť"), #selector(NSText.paste(_:)), "v"), item(L("Select All", "Vybrať všetko"), #selector(NSText.selectAll(_:)), "a"),
        ])
        sub(L("View", "Zobraziť"), [
            item(L("Actual Size", "Skutočná veľkosť"), #selector(menuZoomReset(_:)), "0"),
            item(L("Zoom In", "Zväčšiť"), #selector(menuZoomIn(_:)), "+"), item(L("Zoom Out", "Zmenšiť"), #selector(menuZoomOut(_:)), "-"), .separator(),
            item(L("Enter Full Screen", "Celá obrazovka"), #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        NSApp.windowsMenu = sub(L("Window", "Okno"), [
            item(L("Minimize", "Minimalizovať"), #selector(NSWindow.performMiniaturize(_:)), "m"), item(L("Zoom", "Prispôsobiť veľkosť"), #selector(NSWindow.performZoom(_:))),
        ])
        NSApp.helpMenu = sub(L("Help", "Pomocník"), [item(L("\(appName) on GitHub", "Stránka projektu na GitHube"), #selector(menuHome(_:)))])
        NSApp.mainMenu = main
    }

    #if SELFTEST
    // Len testovacie zostavenie: spustí skript, vypíše výsledok, uloží snímku a skončí.
    var selfTestDownload: [String] = []
    func selfTest() {
        let env = ProcessInfo.processInfo.environment
        guard let f = env["TEST_JS"], let js = try? String(contentsOfFile: f, encoding: .utf8) else { return }
        granted.formUnion((env["TEST_GRANT"] ?? "").split(separator: ":").map(String.init))
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
            self.webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { r in
                switch r { case .success(let v): print("RESULT", v); case .failure(let e): print("ERROR", e) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                    if !self.selfTestDownload.isEmpty { print("DOWNLOAD", self.selfTestDownload[0], "|", self.selfTestDownload[1].prefix(80).replacingOccurrences(of: "\n", with: "⏎")) }
                    self.webView.takeSnapshot(with: nil) { img, _ in
                        if let t = img?.tiffRepresentation, let p = NSBitmapImageRep(data: t)?.representation(using: .png, properties: [:]), let o = env["TEST_PNG"] {
                            try? p.write(to: URL(fileURLWithPath: o))
                        }
                        fflush(stdout); NSApp.terminate(nil)
                    }
                }
            }
        }
    }
    #endif
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
