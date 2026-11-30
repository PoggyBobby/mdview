import AppKit
import WebKit
import UniformTypeIdentifiers
import CryptoKit

let appName = "MDView"

// MARK: - Preferences

enum Prefs {
    /// Test runs (--snapshot, --self-test) get their own settings and support folder, so they never touch the user's.
    static let testing = CommandLine.arguments.contains("--snapshot") || CommandLine.arguments.contains("--self-test")
    static let d: UserDefaults = {
        guard testing, let suite = UserDefaults(suiteName: "one.sellab.mdview.tests") else { return .standard }
        if ProcessInfo.processInfo.environment["MDVIEW_KEEP_TEST_PREFS"] == nil { suite.removePersistentDomain(forName: "one.sellab.mdview.tests") }
        return suite
    }()
    static var zoom: CGFloat {
        get { let z = d.double(forKey: "zoom"); return z > 0 ? CGFloat(z) : 1 }
        set { d.set(Double(newValue), forKey: "zoom") }
    }
    static var tocOpen: Bool {
        get { d.bool(forKey: "tocOpen") }
        set { d.set(newValue, forKey: "tocOpen") }
    }
    static var appearance: String {          // "system" | "light" | "dark"
        get { d.string(forKey: "appearance") ?? "system" }
        set { d.set(newValue, forKey: "appearance") }
    }
    static var editorApp: String? { d.string(forKey: "EditorApp") }   // name, bundle id, or path
    static var editLayout: String {          // "split" | "edit": the layout the Edit button returns to
        get { d.string(forKey: "editLayout") == "edit" ? "edit" : "split" }
        set { d.set(newValue, forKey: "editLayout") }
    }

    static var checkUpdates: Bool {
        get { d.object(forKey: "checkUpdates") as? Bool ?? true }
        set { d.set(newValue, forKey: "checkUpdates") }
    }
    static var imageFolder: String { d.string(forKey: "imageFolder") ?? "" }
    /// On/off settings that default to on.
    static func flag(_ key: String) -> Bool { d.object(forKey: key) as? Bool ?? true }
    /// Where mdview keeps its own files: custom.css, version history, downloaded updates.
    static let support: URL = {
        if testing { return URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("mdview-tests-\(ProcessInfo.processInfo.processIdentifier)", isDirectory: true) }
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSHomeDirectory())
        return base.appendingPathComponent("mdview", isDirectory: true)
    }()
    static var customCSS: URL { support.appendingPathComponent("custom.css") }

    /// Everything the Settings sheet in the page shows.
    static var settings: [String: Any] {
        ["appearance": appearance,
         "defaultMode": d.string(forKey: "defaultMode") ?? "read",
         "editorFontSize": d.integer(forKey: "editorFontSize") > 0 ? d.integer(forKey: "editorFontSize") : 14,
         "highlight": d.object(forKey: "highlight") as? Bool ?? true,
         "spellcheck": d.object(forKey: "spellcheck") as? Bool ?? true,
         "imageFolder": imageFolder,
         "externalEditor": editorApp ?? "",
         "checkUpdates": checkUpdates,
         "autoUpdate": flag("autoUpdate"), "autoPair": flag("autoPair"), "pasteMarkdown": flag("pasteMarkdown"), "history": flag("history"),
         "version": Updater.current,
         "canMakeDefault": true]
    }
    /// Stores one setting changed in the page. Unknown keys and wrong types are ignored.
    static func set(_ key: String, _ value: Any) {
        switch (key, value) {
        case ("appearance", let v as String) where ["system", "light", "dark"].contains(v): appearance = v
        case ("defaultMode", let v as String) where ["read", "split", "edit"].contains(v): d.set(v, forKey: key)
        case ("editorFontSize", let v as NSNumber) where (10...28).contains(v.intValue): d.set(v.intValue, forKey: key)
        case ("highlight", let v as Bool), ("spellcheck", let v as Bool), ("checkUpdates", let v as Bool), ("autoUpdate", let v as Bool),
             ("autoPair", let v as Bool), ("pasteMarkdown", let v as Bool), ("history", let v as Bool): d.set(v, forKey: key)
        case ("imageFolder", let v as String): d.set(v, forKey: key)
        case ("externalEditor", let v as String): if v.isEmpty { d.removeObject(forKey: "EditorApp") } else { d.set(v, forKey: "EditorApp") }
        default: break
        }
    }

    static func scroll(for url: URL) -> Int {
        ((d.dictionary(forKey: "scroll") as? [String: [Int]])?[url.path])?.first ?? 0
    }
    static func setScroll(_ y: Int, for url: URL) {
        var all = (d.dictionary(forKey: "scroll") as? [String: [Int]]) ?? [:]
        all[url.path] = [y, Int(Date().timeIntervalSince1970)]
        if all.count > 400 {
            let oldest = all.sorted { ($0.value.last ?? 0) < ($1.value.last ?? 0) }.prefix(all.count - 300)
            for (k, _) in oldest { all[k] = nil }
        }
        d.set(all, forKey: "scroll")
    }
}

// MARK: - Script message proxy (avoids the WKUserContentController retain cycle)

final class MessageProxy: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        target?.userContentController(c, didReceive: m)
    }
}

// MARK: - Document window (url == nil shows the start page)

final class Document: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, NSMenuItemValidation {
    private(set) var url: URL?
    private(set) var root: URL?
    private var backStack: [URL] = [], forwardStack: [URL] = []      // other notes visited in this window
    let untitled: Bool                 // a new document that has not been saved anywhere yet
    private var encoding = String.Encoding.utf8
    let window: NSWindow
    let webView: WKWebView
    private var watcher: DispatchSourceFileSystemObject?
    private var refreshTimer: Timer?
    private var lastContent = ""
    private var pendingAnchor: String?
    private var pageLoaded = false
    private var exporting = false
    private var readable = true
    private var startMode: String?
    private(set) var mode = "read"
    var closeConfirmed = false
    var isEdited: Bool { window.isDocumentEdited }
    var snapshotPath: String?          // debug: --snapshot <png|pdf|html>
    private(set) var lastRenderMs = -1

    var isStart: Bool { url == nil && !untitled }
    var loaded: Bool { pageLoaded }
    var pageURL: URL { url.map(Template.baseURL) ?? Template.startBase }

    init(url: URL?, anchor: String? = nil, startMode: String? = nil, untitled: Bool = false) {
        self.url = url
        self.untitled = untitled && url == nil
        self.startMode = startMode
        self.root = url.map(Roots.root)
        self.pendingAnchor = anchor
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(SchemeHandler.shared, forURLScheme: schemeName)
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 900, height: 760), configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 760),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        super.init()

        if let root { Roots.allow(root) }
        config.userContentController.add(MessageProxy(self), name: "mdv")
        let errorHook = """
        window.addEventListener('error', e => { try { webkit.messageHandlers.mdv.postMessage({type:'error', message: String(e.message) + ' @ ' + (e.filename||'') + ':' + e.lineno}); } catch (_) {} });
        window.addEventListener('unhandledrejection', e => { try { webkit.messageHandlers.mdv.postMessage({type:'error', message: 'unhandled: ' + String(e.reason && e.reason.message || e.reason)}); } catch (_) {} });
        """
        config.userContentController.addUserScript(WKUserScript(source: errorHook, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if #available(macOS 13.3, *) { webView.isInspectable = true }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsMagnification = true
        webView.allowsBackForwardNavigationGestures = false
        webView.pageZoom = Prefs.zoom
        webView.underPageBackgroundColor = .windowBackgroundColor
        webView.autoresizingMask = [.width, .height]

        window.title = url?.lastPathComponent ?? (self.untitled ? "Untitled" : appName)
        window.representedURL = url
        window.contentView = webView
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 420, height: 300)
        window.tabbingIdentifier = "MDViewDocument"
        window.setFrameAutosaveName("MDViewWindow")
        applyAppearance()
        load()
        if url != nil { startWatching() }
    }

    deinit { refreshTimer?.invalidate() }

    // MARK: Loading / refreshing

    private func readMarkdown() -> String? {
        guard let url else { return nil }
        // Remember how the file was encoded, so saving writes it back the same way.
        if let s = try? String(contentsOf: url, encoding: .utf8) { encoding = .utf8; return s }
        var enc = String.Encoding.utf8
        if let s = try? String(contentsOf: url, usedEncoding: &enc) { encoding = enc; return s }
        if let d = try? Data(contentsOf: url), let s = String(data: d, encoding: .isoLatin1) { encoding = .isoLatin1; return s }
        return nil
    }

    func load() {
        pageLoaded = false
        if let url {
            let text = readMarkdown()
            readable = text != nil
            let md = text ?? "> **MDView:** could not read `\(url.path)`."
            lastContent = md
            var options: [String: Any] = ["canEdit": readable, "editLayout": Prefs.editLayout, "settings": Prefs.settings,
                                          "canBack": !backStack.isEmpty, "canForward": !forwardStack.isEmpty]
            if let m = startMode, readable { options["startMode"] = m; startMode = nil }
            webView.loadHTMLString(Template.html(markdown: md, fileURL: url, scrollY: Prefs.scroll(for: url), tocOpen: Prefs.tocOpen, options: options), baseURL: pageURL)
        } else if untitled {
            let options: [String: Any] = ["untitled": true, "editLayout": Prefs.editLayout, "startMode": Prefs.editLayout, "settings": Prefs.settings]
            webView.loadHTMLString(Template.html(markdown: "", fileURL: nil, scrollY: 0, tocOpen: false, options: options), baseURL: pageURL)
        } else {
            webView.loadHTMLString(Template.html(markdown: nil, fileURL: nil, scrollY: 0, tocOpen: false, recents: AppDelegate.shared.recentEntries(),
                                                 options: ["settings": Prefs.settings]), baseURL: pageURL)
        }
    }

    private func scheduleRefresh() {
        refreshTimer?.invalidate()
        refreshTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: false) { [weak self] _ in self?.refresh() }
    }

    func refresh(force: Bool = false) {
        guard let url else { if force { load() }; return }
        guard let md = readMarkdown() else { if !isEdited { window.title = url.lastPathComponent + " (missing)" }; return }
        if !readable { load(); return }                      // the file became readable: start over with editing enabled
        guard force || md != lastContent else { return }
        lastContent = md
        guard pageLoaded else { return }
        webView.evaluateJavaScript("MDV.fileChanged(\(Template.jsString(md)))")
    }

    // MARK: Moving between notes in one window

    /// Shows another file in this window. `record` adds the current file to the back list.
    func navigate(to newURL: URL, anchor: String? = nil, record: Bool = true) {
        guard let old = url else { return }
        if record { backStack.append(old); forwardStack.removeAll() }
        stopWatching()
        if let root { Roots.release(root) }
        url = newURL
        root = Roots.root(for: newURL)
        if let root { Roots.allow(root) }
        pendingAnchor = anchor
        mode = "read"
        window.isDocumentEdited = false
        window.title = newURL.lastPathComponent
        window.representedURL = newURL
        load()
        startWatching()
    }
    var canLeave: Bool { url != nil && !isEdited }
    @objc func goBack(_ sender: Any?) {
        guard canLeave, let current = url, let target = backStack.popLast() else { return }
        forwardStack.append(current); navigate(to: target, record: false)
    }
    @objc func goForward(_ sender: Any?) {
        guard canLeave, let current = url, let target = forwardStack.popLast() else { return }
        backStack.append(current); navigate(to: target, record: false)
    }

    /// Notes in this vault that link to the current one, found off the main thread.
    private func findBacklinks() {
        guard let url, let root else { return }
        let name = NSRegularExpression.escapedPattern(for: url.deletingPathExtension().lastPathComponent)
        let file = NSRegularExpression.escapedPattern(for: url.lastPathComponent.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? url.lastPathComponent)
        let plainFile = NSRegularExpression.escapedPattern(for: url.lastPathComponent)
        guard let re = try? NSRegularExpression(pattern: "\\[\\[\\s*(?:[^\\]|#\\n]*/)?\(name)\\s*(?:[#|][^\\]\\n]*)?\\]\\]|\\]\\(\\s*<?[^)\\n]*(?:\(file)|\(plainFile))",
                                                options: [.caseInsensitive]) else { return }
        let files = Roots.noteFiles(in: root).filter { $0 != url.path }.prefix(4000)
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var found: [[String: String]] = []
            for path in files {
                guard let size = (try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? Int, size < 2_000_000,
                      let text = try? String(contentsOfFile: path, encoding: .utf8),
                      let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)), let r = Range(m.range, in: text) else { continue }
                let line = text[text.lineRange(for: r)].trimmingCharacters(in: .whitespacesAndNewlines)
                found.append(["name": ((path as NSString).lastPathComponent as NSString).deletingPathExtension, "path": path, "text": String(line.prefix(160))])
            }
            found.sort { ($0["name"] ?? "").localizedCaseInsensitiveCompare($1["name"] ?? "") == .orderedAscending }
            guard let json = try? JSONSerialization.data(withJSONObject: found) else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.url == url else { return }
                self.webView.evaluateJavaScript("MDV.setBacklinks(\(String(decoding: json, as: UTF8.self)))")
            }
        }
    }

    // MARK: Saving

    /// Writes the editor's text to the file. Returns nil on success, or the reason it failed.
    private func write(_ text: String) -> String? {
        guard let url else { return "No file" }
        do {
            // Same encoding the file was read in; if the text no longer fits it (an emoji in a Latin-1 file), UTF-8.
            var data = text.data(using: encoding)
            if data == nil { encoding = .utf8; data = Data(text.utf8) }
            if readable, Prefs.flag("history"), lastContent != text { History.keep(lastContent, for: url) }      // what is about to be replaced
            try data!.write(to: url, options: .atomic)
            lastContent = text
            return nil
        } catch { return error.localizedDescription }
    }

    /// A file name suggested from the first line of an untitled document.
    private func suggestedName(for text: String) -> String {
        let first = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let cleaned = first.replacingOccurrences(of: #"^[#>\-*+\s]+"#, with: "", options: .regularExpression)
            .components(separatedBy: CharacterSet(charactersIn: "/:\\?%*|\"<>")).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        return (cleaned.isEmpty ? "Untitled" : String(cleaned.prefix(60))) + ".md"
    }

    /// Untitled documents: ask where to put the file, write it, and call back with its location (nil if cancelled).
    private func saveUntitled(_ text: String, then done: @escaping (URL?) -> Void) {
        let store: (URL) -> Void = { [weak self] out in
            do { try Data(text.utf8).write(to: out, options: .atomic); done(out) }
            catch {
                guard let self else { done(nil); return }
                NSAlert(error: error).beginSheetModal(for: self.window) { _ in done(nil) }
            }
        }
        if let path = ProcessInfo.processInfo.environment["MDVIEW_TEST_SAVE_PATH"] { store(URL(fileURLWithPath: path)); return }   // self-test: no panel
        let p = NSSavePanel()
        p.allowedContentTypes = [markdownType]
        p.nameFieldStringValue = suggestedName(for: text)
        p.beginSheetModal(for: window) { r in
            if r == .OK, let out = p.url { store(out) } else { done(nil) }
        }
    }

    /// Stores a pasted or dropped image next to the document and tells the page what to link to.
    private func saveImage(_ body: [String: Any]) {
        let id = (body["id"] as? NSNumber)?.intValue ?? 0
        let reply: (String, String) -> Void = { [weak self] path, error in
            self?.webView.evaluateJavaScript("MDV.imageSaved(\(id), \(Template.jsString(path)), \(Template.jsString(error)))")
        }
        guard let url else { reply("", "save the document first"); return }
        guard let b64 = body["data"] as? String, let data = Data(base64Encoded: b64), !data.isEmpty else { reply("", "the image was empty"); return }
        let folder = Prefs.imageFolder.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        guard !folder.split(separator: "/").contains("..") else { reply("", "the image folder must be inside the note’s folder"); return }
        var dir = url.deletingLastPathComponent()
        if !folder.isEmpty { dir.appendPathComponent(folder, isDirectory: true) }
        let given = (body["name"] as? String ?? "") as NSString
        let byMime = ["image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
                      "image/heic": "heic", "image/tiff": "tiff", "image/bmp": "bmp", "image/avif": "avif"]
        let ext = byMime[body["mime"] as? String ?? ""] ?? (given.pathExtension.isEmpty ? "png" : given.pathExtension.lowercased())
        var stem = given.deletingPathExtension.components(separatedBy: CharacterSet(charactersIn: "/:\\?%*|\"<>")).joined(separator: "-")
        if stem.isEmpty || ["image", "pasted image", "unknown"].contains(stem.lowercased()) {
            let f = DateFormatter(); f.dateFormat = "yyyyMMdd-HHmmss"; f.locale = Locale(identifier: "en_US_POSIX")
            stem = url.deletingPathExtension().lastPathComponent + "-" + f.string(from: Date())
        }
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            var name = "\(stem).\(ext)", n = 2
            while FileManager.default.fileExists(atPath: dir.appendingPathComponent(name).path) { name = "\(stem)-\(n).\(ext)"; n += 1 }
            try data.write(to: dir.appendingPathComponent(name), options: .atomic)
            reply(folder.isEmpty ? name : folder + "/" + name, "")
        } catch { reply("", error.localizedDescription) }
    }

    func applySettings() {
        applyAppearance()
        guard pageLoaded, let json = try? JSONSerialization.data(withJSONObject: Prefs.settings) else { return }
        webView.evaluateJavaScript("MDV.applySettings(\(String(decoding: json, as: UTF8.self)))")
    }
    @objc func showSettings(_ sender: Any?) { webView.evaluateJavaScript("MDV.openSettings()") }
    func announceUpdate(_ version: String) { webView.evaluateJavaScript("MDV.updateAvailable(\(Template.jsString(version)))") }

    /// Asks the page for its text and saves it; used when closing or quitting with unsaved changes.
    private func saveFromPage(_ done: @escaping (Bool) -> Void) {
        webView.evaluateJavaScript("MDV.getText()") { [weak self] result, _ in
            guard let self, let text = result as? String else { done(false); return }
            if self.untitled { self.saveUntitled(text) { done($0 != nil) }; return }
            if let reason = self.write(text) {
                let a = NSAlert(); a.alertStyle = .warning
                a.messageText = "The document could not be saved."; a.informativeText = reason
                a.beginSheetModal(for: self.window) { _ in done(false) }
            } else {
                self.webView.evaluateJavaScript("MDV.fileChanged(\(Template.jsString(text)))")
                done(true)
            }
        }
    }

    /// Save / Cancel / Don't Save. Calls back with true when the window may go away.
    func confirmClose(_ done: @escaping (Bool) -> Void) {
        guard isEdited, url != nil || untitled else { done(true); return }
        let a = NSAlert()
        a.messageText = "Do you want to save the changes made to “\(url?.lastPathComponent ?? "Untitled")”?"
        a.informativeText = "Your changes will be lost if you don’t save them."
        a.addButton(withTitle: "Save")
        a.addButton(withTitle: "Cancel")
        a.addButton(withTitle: "Don’t Save")
        a.buttons[2].hasDestructiveAction = true
        window.makeKeyAndOrderFront(nil)
        a.beginSheetModal(for: window) { [weak self] r in
            switch r {
            case .alertFirstButtonReturn: self?.saveFromPage(done) ?? done(false)
            case .alertThirdButtonReturn: done(true)
            default: done(false)
            }
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard isEdited, !closeConfirmed else { return true }
        confirmClose { [weak self] ok in
            guard ok, let self else { return }
            self.closeConfirmed = true
            self.window.close()
        }
        return false
    }

    func scrollTo(anchor: String) {
        if pageLoaded { webView.evaluateJavaScript("MDV.scrollToHeading(\(Template.jsString(anchor)))") }
        else { pendingAnchor = anchor }
    }

    // MARK: File watching

    private func startWatching() {
        stopWatching()
        guard let url else { return }
        let fd = open(url.path, O_EVTONLY)
        guard fd >= 0 else { return }
        let src = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .extend, .delete, .rename, .attrib, .revoke], queue: .main)
        src.setEventHandler { [weak self] in
            guard let self else { return }
            let ev = src.data
            if ev.contains(.delete) || ev.contains(.rename) || ev.contains(.revoke) {
                // Atomic-save editors replace the file: re-arm on the new inode after a moment.
                self.stopWatching()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                    self?.startWatching(); self?.scheduleRefresh()
                }
            } else {
                self.scheduleRefresh()
            }
        }
        src.setCancelHandler { close(fd) }
        src.resume()
        watcher = src
    }

    private func stopWatching() { watcher?.cancel(); watcher = nil }

    // MARK: Appearance

    func applyAppearance() {
        switch ProcessInfo.processInfo.environment["MDVIEW_APPEARANCE"] ?? Prefs.appearance {
        case "light": window.appearance = NSAppearance(named: .aqua)
        case "dark":  window.appearance = NSAppearance(named: .darkAqua)
        default:      window.appearance = nil
        }
    }

    // MARK: Menu actions (reached through the responder chain as window delegate)

    @objc func reloadDocument(_ sender: Any?) { refresh(force: true) }
    @objc func revealInFinder(_ sender: Any?) { if let url { NSWorkspace.shared.activateFileViewerSelecting([url]) } }
    @objc func editInEditor(_ sender: Any?) { if let url { AppDelegate.shared.edit(url) } }
    @objc func saveDocument(_ sender: Any?) { webView.evaluateJavaScript("MDV.save()") }
    @objc func toggleEditing(_ sender: Any?) { webView.evaluateJavaScript("MDV.toggleEdit()") }
    @objc func modeRead(_ sender: Any?) { webView.evaluateJavaScript("MDV.setMode('read')") }
    @objc func modeSplit(_ sender: Any?) { webView.evaluateJavaScript("MDV.setMode('split')") }
    @objc func modeEdit(_ sender: Any?) { webView.evaluateJavaScript("MDV.setMode('edit')") }
    @objc func formatText(_ sender: NSMenuItem) {
        if let name = sender.representedObject as? String { webView.evaluateJavaScript("MDV.format(\(Template.jsString(name)))") }
    }
    @objc func pageCommand(_ sender: NSMenuItem) {
        if let name = sender.representedObject as? String { webView.evaluateJavaScript("MDV.command(\(Template.jsString(name)))") }
    }
    private func perform(action: String) {
        switch action {
        case "back":           goBack(nil)
        case "forward":        goForward(nil)
        case "customCSS":      AppDelegate.shared.openCustomCSS()
        case "downloadUpdate": Updater.download(manual: true)
        case "installUpdate":  Updater.installNow()
        case "new":            AppDelegate.shared.newDocument(nil)
        case "open":           AppDelegate.shared.showOpenPanel()
        case "makeDefault":    AppDelegate.shared.setDefaultApp(nil)
        case "checkUpdates":   Updater.check(manual: true)
        case "openRelease":    NSWorkspace.shared.open(Updater.page)
        case "skipUpdate":     if let v = Updater.available { Prefs.d.set(v, forKey: "skippedVersion") }
        case "exportHTML":     exportHTML(nil)
        case "exportPDF":      exportPDF(nil)
        case "print":          printDocument(nil)
        case "externalEditor": editInEditor(nil)
        case "reveal":         revealInFinder(nil)
        case "copyPath":       copyPath(nil)
        default: break
        }
    }
    @objc func toggleOutline(_ sender: Any?) { webView.evaluateJavaScript("MDV.toggleTOC()") }
    @objc func findInPage(_ sender: Any?) { webView.evaluateJavaScript("MDV.find()") }
    @objc func findNext(_ sender: Any?) { webView.evaluateJavaScript("MDV.findNext()") }
    @objc func findPrevious(_ sender: Any?) { webView.evaluateJavaScript("MDV.findPrev()") }
    @objc func copyPath(_ sender: Any?) {
        guard let url else { return }
        NSPasteboard.general.clearContents(); NSPasteboard.general.setString(url.path, forType: .string)
    }
    @objc func exportPDF(_ sender: Any?) {
        guard let url else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = url.deletingPathExtension().lastPathComponent + ".pdf"
        panel.directoryURL = url.deletingLastPathComponent()
        panel.beginSheetModal(for: window) { [weak self] r in
            guard r == .OK, let out = panel.url, let self else { return }
            self.writePDF(to: out) { ok in if !ok { NSSound.beep() } }
        }
    }
    @objc func exportHTML(_ sender: Any?) {
        guard let url else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.html]
        panel.nameFieldStringValue = url.deletingPathExtension().lastPathComponent + ".html"
        panel.directoryURL = url.deletingLastPathComponent()
        panel.beginSheetModal(for: window) { [weak self] r in
            guard r == .OK, let out = panel.url, let self else { return }
            self.writeHTML(to: out) { ok in if !ok { NSSound.beep() } }
        }
    }
    private var pdfDone: ((Bool) -> Void)?
    private var pdfOut: URL?
    /// Paged PDF through the print system, so it gets real pages, a title header and page numbers (set in the page's print CSS).
    func writePDF(to out: URL, completion: @escaping (Bool) -> Void) {
        exporting = true
        webView.evaluateJavaScript("MDV.setExporting(false)") { [weak self] _, _ in     // flushes pending edits into the preview
            guard let self else { return }
            let info = NSPrintInfo(dictionary: [.jobDisposition: NSPrintInfo.JobDisposition.save, .jobSavingURL: out])
            info.horizontalPagination = .fit
            info.verticalPagination = .automatic
            info.isHorizontallyCentered = false
            info.isVerticallyCentered = false
            info.topMargin = 56; info.bottomMargin = 56; info.leftMargin = 48; info.rightMargin = 48
            info.dictionary()[NSPrintInfo.AttributeKey.headerAndFooter] = true        // title on top, page number below
            info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = out
            let op = self.webView.printOperation(with: info)
            op.showsPrintPanel = false
            op.showsProgressPanel = false
            op.jobTitle = self.window.title
            op.view?.frame = NSRect(origin: .zero, size: info.paperSize)
            self.pdfDone = completion; self.pdfOut = out
            op.runModal(for: self.window, delegate: self, didRun: #selector(self.pdfFinished(_:success:contextInfo:)), contextInfo: nil)
        }
    }
    @objc private func pdfFinished(_ op: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?) {
        exporting = false
        let done = pdfDone; pdfDone = nil
        let ok = success && pdfOut.map { FileManager.default.fileExists(atPath: $0.path) } == true
        done?(ok)
    }
    /// Writes a file the page built (the Word export): asks where, or uses the --snapshot path.
    private func saveFile(named name: String, base64: String) {
        guard let data = Data(base64Encoded: base64) else { NSSound.beep(); return }
        if let path = snapshotPath { let ok = (try? data.write(to: URL(fileURLWithPath: path))) != nil; print(ok ? "docx written: \(path)" : "docx failed"); exit(ok ? 0 : 1) }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.directoryURL = url?.deletingLastPathComponent()
        panel.beginSheetModal(for: window) { r in
            guard r == .OK, let out = panel.url else { return }
            if (try? data.write(to: out, options: .atomic)) == nil { NSSound.beep() }
        }
    }
    func writeHTML(to out: URL, completion: @escaping (Bool) -> Void) {
        guard let url else { completion(false); return }
        webView.evaluateJavaScript("MDV.exportData()") { result, _ in
            guard let d = result as? [String: Any], let body = d["html"] as? String else { completion(false); return }
            let html = HTMLExport.standalone(title: (d["title"] as? String) ?? url.lastPathComponent, body: body,
                                             math: d["math"] as? Bool ?? false, fileURL: url)
            completion((try? html.write(to: out, atomically: true, encoding: .utf8)) != nil)
        }
    }
    @objc func printDocument(_ sender: Any?) {
        let info = NSPrintInfo.shared.copy() as! NSPrintInfo
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        info.topMargin = 40; info.bottomMargin = 40; info.leftMargin = 40; info.rightMargin = 40
        let op = webView.printOperation(with: info)
        op.view?.frame = NSRect(origin: .zero, size: info.paperSize)
        op.showsPrintPanel = true
        op.showsProgressPanel = true
        op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        guard let action = item.action else { return true }
        if action == #selector(saveDocument(_:)) { return isEdited || untitled }
        if action == #selector(goBack(_:)) { return canLeave && !backStack.isEmpty }
        if action == #selector(goForward(_:)) { return canLeave && !forwardStack.isEmpty }
        if action == #selector(pageCommand(_:)) {
            let name = item.representedObject as? String ?? ""
            if isStart { return false }
            if untitled, ["history", "quickOpen"].contains(name) { return false }
            return true
        }
        if untitled, [#selector(reloadDocument(_:)), #selector(revealInFinder(_:)), #selector(editInEditor(_:)), #selector(copyPath(_:)),
                      #selector(exportPDF(_:)), #selector(exportHTML(_:))].contains(action) { return false }
        let modes: [Selector: String] = [#selector(modeRead(_:)): "read", #selector(modeSplit(_:)): "split", #selector(modeEdit(_:)): "edit"]
        if let m = modes[action] { item.state = (!isStart && mode == m) ? .on : .off; return !isStart && (readable || m == "read") }
        if action == #selector(toggleEditing(_:)) || action == #selector(formatText(_:)) { return !isStart && readable }
        if action == #selector(editInEditor(_:)), let app = AppDelegate.shared.editorURL() {
            item.title = "Open in \(FileManager.default.displayName(atPath: app.path).replacingOccurrences(of: ".app", with: ""))"
        }
        guard isStart else { return true }
        let documentOnly: [Selector] = [#selector(reloadDocument(_:)), #selector(revealInFinder(_:)), #selector(editInEditor(_:)),
                                        #selector(toggleOutline(_:)), #selector(findInPage(_:)), #selector(findNext(_:)),
                                        #selector(findPrevious(_:)), #selector(copyPath(_:)), #selector(exportPDF(_:)),
                                        #selector(exportHTML(_:)), #selector(printDocument(_:))]
        return !documentOnly.contains(action)
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let body = m.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "scroll":    if !exporting, let url, let y = body["y"] as? Int { Prefs.setScroll(y, for: url) }
        case "toc":       Prefs.tocOpen = body["open"] as? Bool ?? false
        case "wikilink":  if let t = body["target"] as? String { openWikilink(t, anchor: body["anchor"] as? String ?? "", newWindow: body["newWindow"] as? Bool ?? false) }
        case "copyRich":
            guard let html = body["html"] as? String else { break }
            let pb = NSPasteboard.general; pb.clearContents()
            pb.setString(html, forType: .html); pb.setString(body["text"] as? String ?? "", forType: .string)
        case "saveFile":  if let n = body["name"] as? String, let d = body["data"] as? String { saveFile(named: n, base64: d) }
        case "backlinks": findBacklinks()
        case "history":
            guard let url, let json = try? JSONSerialization.data(withJSONObject: History.list(for: url)) else { break }
            webView.evaluateJavaScript("MDV.setHistory(\(String(decoding: json, as: UTF8.self)))")
        case "historyGet":
            guard let url, let id = body["id"] as? String else { break }
            let text = History.text(id, for: url)
            webView.evaluateJavaScript("MDV.historyText(\(Template.jsString(id)), \(text.map(Template.jsString) ?? "null"))")
        case "copy":      if let t = body["text"] as? String { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t, forType: .string) }
        case "save":
            guard let text = body["text"] as? String else { break }
            if untitled {                                   // first save: pick a place, then carry on in a window for that file
                saveUntitled(text) { [weak self] out in
                    guard let self, let out else { return }
                    self.closeConfirmed = true
                    AppDelegate.shared.open(out, startMode: self.mode == "read" ? nil : self.mode, replacing: self)
                }
                break
            }
            let failure = write(text)
            webView.evaluateJavaScript("MDV.saved(\(failure == nil), \(Template.jsString(failure ?? "")))")
        case "dirty":     window.isDocumentEdited = body["dirty"] as? Bool ?? false
        case "mode":      mode = body["mode"] as? String ?? "read"
        case "pref":      if body["key"] as? String == "editLayout", let v = body["value"] as? String { Prefs.editLayout = v }
        case "action":    if let name = body["name"] as? String { perform(action: name) }
        case "setting":   if let key = body["key"] as? String, let value = body["value"] { Prefs.set(key, value); AppDelegate.shared.settingsChanged() }
        case "image":     saveImage(body)
        case "notes":
            guard let root else { break }
            let base = root.standardizedFileURL.path
            let notes: [[String: String]] = Roots.noteFiles(in: root).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }.prefix(8000).map { path in
                var dir = (path as NSString).deletingLastPathComponent
                dir = dir.hasPrefix(base) ? String(dir.dropFirst(base.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/")) : dir
                return ["name": ((path as NSString).lastPathComponent as NSString).deletingPathExtension, "dir": dir, "path": path]
            }
            guard let json = try? JSONSerialization.data(withJSONObject: notes) else { break }
            webView.evaluateJavaScript("MDV.setNotes(\(String(decoding: json, as: UTF8.self)))")
        case "title":     if let url { let t = (body["title"] as? String ?? "").trimmingCharacters(in: .whitespaces); window.title = t.isEmpty ? url.lastPathComponent : t }
        case "open":      if let p = body["path"] as? String { AppDelegate.shared.open(URL(fileURLWithPath: p), from: self, newWindow: body["newWindow"] as? Bool ?? false) }
        case "openPanel": AppDelegate.shared.showOpenPanel()
        case "rendered":  lastRenderMs = body["ms"] as? Int ?? -1
        case "error":     if SchemeHandler.debug || snapshotPath != nil { fputs("page error: \(body["message"] as? String ?? "?")\n", stderr) }
        default: break
        }
    }

    private func openWikilink(_ target: String, anchor: String, newWindow: Bool) {
        guard let url, let u = Roots.resolveWikilink(target, from: url) else { NSSound.beep(); return }
        if mdExtensions.contains(u.pathExtension.lowercased()) { AppDelegate.shared.open(u, anchor: anchor.isEmpty ? nil : anchor, from: self, newWindow: newWindow) }
        else { AppDelegate.shared.handle(link: u) }
    }

    // MARK: WKNavigationDelegate / WKUIDelegate

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let target = action.request.url else { decisionHandler(.cancel); return }
        if action.navigationType == .other, target.absoluteString == pageURL.absoluteString { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        AppDelegate.shared.handle(link: Document.fileLink(from: target), from: self, newWindow: action.modifierFlags.contains(.command))
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { AppDelegate.shared.handle(link: Document.fileLink(from: u), from: self, newWindow: true) }
        return nil
    }

    /// Links inside the page resolve against the mdview:// base; map them back to file URLs (keeping the fragment).
    static func fileLink(from url: URL) -> URL {
        guard url.scheme == schemeName, (url.host ?? "").isEmpty else { return url }
        var c = URLComponents(); c.scheme = "file"; c.path = url.path; c.fragment = url.fragment
        return c.url ?? url
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageLoaded = true
        if let a = pendingAnchor { pendingAnchor = nil; scrollTo(anchor: a) }
        if url != nil, let md = readMarkdown(), md != lastContent { lastContent = md; refresh(force: true) }
        if snapshotPath != nil, let js = ProcessInfo.processInfo.environment["MDVIEW_SNAPSHOT_JS"] {   // tests: drive the page before capturing
            webView.evaluateJavaScript(js) { _, err in if let err { fputs("snapshot js: \(err.localizedDescription)\n", stderr) } }
        }
        if let path = snapshotPath {
            let delay = Double(ProcessInfo.processInfo.environment["MDVIEW_SNAPSHOT_DELAY"] ?? "") ?? 1.0
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self else { return }
                print("rendered in \(self.lastRenderMs) ms")
                let finish: (Bool, String) -> Void = { ok, what in print(ok ? "\(what) written: \(path)" : "\(what) failed"); exit(ok ? 0 : 1) }
                let out = URL(fileURLWithPath: path)
                if path.lowercased().hasSuffix(".pdf") { self.writePDF(to: out) { finish($0, "pdf") }; return }
                if path.lowercased().hasSuffix(".html") { self.writeHTML(to: out) { finish($0, "html") }; return }
                if path.lowercased().hasSuffix(".docx") { self.webView.evaluateJavaScript("MDV.command('exportDOCX')"); return }      // saveFile finishes the run
                self.webView.takeSnapshot(with: nil) { image, _ in
                    if let image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                       let png = rep.representation(using: .png, properties: [:]) {
                        finish((try? png.write(to: out)) != nil, "snapshot")
                    } else { finish(false, "snapshot") }
                }
            }
        }
    }

    // MARK: NSWindowDelegate

    func windowWillClose(_ notification: Notification) {
        stopWatching()
        refreshTimer?.invalidate()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "mdv")
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        if let root { Roots.release(root) }
        AppDelegate.shared.documentClosed(self)
    }
}

// MARK: - App delegate

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    static var shared: AppDelegate!
    private(set) var documents: [Document] = []
    private var cascadePoint = NSPoint.zero
    private var appearanceItems: [String: NSMenuItem] = [:]
    private var recentMenu: NSMenu?

    // MARK: Lifecycle

    func applicationWillFinishLaunching(_ n: Notification) { buildMenu() }

    func applicationDidFinishLaunching(_ n: Notification) {
        var args = Array(CommandLine.arguments.dropFirst())
        var snapshot: String?
        if let i = args.firstIndex(of: "--snapshot"), i + 1 < args.count { snapshot = args[i + 1]; args.removeSubrange(i...i + 1) }
        if let i = args.firstIndex(of: "--self-test"), i + 1 < args.count {          // drives the close, quit and save dialogs
            SelfTest.run(in: URL(fileURLWithPath: args[i + 1])); return
        }
        for a in args where !a.hasPrefix("-") { open(URL(fileURLWithPath: a)) }
        if snapshot == nil { Updater.check(manual: false) }
        if let snapshot {
            if documents.isEmpty { newStartWindow() }
            guard let d = documents.last else { return }
            d.snapshotPath = snapshot
            let size = (ProcessInfo.processInfo.environment["MDVIEW_SNAPSHOT_SIZE"] ?? "1000x2300").split(separator: "x").compactMap { Double($0) }
            let w = size.count == 2 ? size[0] : 1000, h = size.count == 2 ? size[1] : 2300
            d.window.setFrame(NSRect(x: 40, y: 40, width: w, height: h), display: true)
        }
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            if e.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, e.charactersIgnoringModifiers == "=" {
                self?.zoomIn(nil); return nil
            }
            return e
        }
    }

    func application(_ sender: NSApplication, open urls: [URL]) { urls.forEach { open($0) } }
    func applicationShouldOpenUntitledFile(_ sender: NSApplication) -> Bool { documents.isEmpty }
    func applicationOpenUntitledFile(_ sender: NSApplication) -> Bool { newStartWindow(); return true }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !SelfTest.running }

    /// Walks through the windows with unsaved changes, one sheet at a time, before quitting.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let edited = documents.filter { $0.isEdited && !$0.closeConfirmed }
        guard !edited.isEmpty else { return .terminateNow }
        func ask(_ i: Int) {
            guard i < edited.count else { sender.reply(toApplicationShouldTerminate: true); return }
            edited[i].confirmClose { ok in
                if ok { edited[i].closeConfirmed = true; ask(i + 1) }
                else { edited.forEach { $0.closeConfirmed = false }; sender.reply(toApplicationShouldTerminate: false) }
            }
        }
        ask(0)
        return .terminateLater
    }

    // MARK: Documents

    func recentEntries() -> [[String: String]] {
        NSDocumentController.shared.recentDocumentURLs.filter { FileManager.default.fileExists(atPath: $0.path) }.prefix(12).map {
            ["name": $0.lastPathComponent, "dir": ($0.deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath, "path": $0.path]
        }
    }

    @objc func newWindow(_ sender: Any?) { newStartWindow() }

    func newStartWindow() {
        let d = Document(url: nil)
        documents.append(d)
        place(d.window)
        d.window.makeKeyAndOrderFront(nil)
        activate()
    }

    /// New document: an untitled window, ready to type. It gets a file the first time it is saved.
    @objc func newDocument(_ sender: Any?) {
        present(Document(url: nil, untitled: true), replacing: nil)
    }

    /// Shows a new document window, taking over the place of `replacing` or of an open start page.
    private func present(_ d: Document, replacing: Document?) {
        let old = replacing ?? documents.first { $0.isStart && $0.window.isKeyWindow } ?? documents.first { $0.isStart }
        documents.append(d)
        if let old {
            d.window.setFrame(old.window.frame, display: false)
            d.window.makeKeyAndOrderFront(nil)
            old.window.close()
        } else {
            place(d.window)
            d.window.makeKeyAndOrderFront(nil)
        }
        activate()
    }

    func settingsChanged() {
        documents.forEach { $0.applySettings() }
        for (k, item) in appearanceItems { item.state = (k == Prefs.appearance) ? .on : .off }
    }
    @objc func showSettings(_ sender: Any?) {
        if documents.isEmpty { newStartWindow() }
        let d = documents.first { $0.window.isKeyWindow } ?? documents.last
        d?.window.makeKeyAndOrderFront(nil)
        d?.showSettings(nil)
    }
    @objc func checkForUpdates(_ sender: Any?) { Updater.check(manual: true) }
    private var frontDocument: Document? { documents.first { $0.window.isKeyWindow } ?? documents.last }
    func announceUpdate(_ version: String) { frontDocument?.announceUpdate(version) }
    func announceReady(_ version: String) { frontDocument?.webView.evaluateJavaScript("MDV.updateReady(\(Template.jsString(version)))") }
    func applicationWillTerminate(_ notification: Notification) { Updater.installOnQuit() }

    /// Creates the user's stylesheet if it is missing and opens it for editing. It applies to new and reloaded windows.
    func openCustomCSS() {
        let file = Prefs.customCSS
        if !FileManager.default.fileExists(atPath: file.path) {
            try? FileManager.default.createDirectory(at: Prefs.support, withIntermediateDirectories: true)
            try? "/* Your own styles for the mdview preview and exports. Reload a document (Cmd+R) to apply changes.\n   Example:\n   main { max-width: 900px; font-family: Georgia, serif; }\n*/\n".write(to: file, atomically: true, encoding: .utf8)
        }
        edit(file)
    }

    /// Opens a file. Coming from a link in `from`, it takes over that window (with a back button) unless that window has
    /// unsaved edits or a new window was asked for.
    func open(_ rawURL: URL, anchor: String? = nil, startMode: String? = nil, replacing: Document? = nil, from: Document? = nil, newWindow: Bool = false) {
        let url = rawURL.standardizedFileURL.resolvingSymlinksInPath()
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), !isDir.boolValue else { NSSound.beep(); return }
        if let d = documents.first(where: { $0.url == url }) {
            d.window.makeKeyAndOrderFront(nil)
            if let a = anchor { d.scrollTo(anchor: a) }
            activate(); return
        }
        if !CommandLine.arguments.contains("--snapshot"), !CommandLine.arguments.contains("--self-test") { NSDocumentController.shared.noteNewRecentDocumentURL(url) }
        if let from, !newWindow, from.canLeave { from.navigate(to: url, anchor: anchor); from.window.makeKeyAndOrderFront(nil); return }
        let d = Document(url: url, anchor: anchor, startMode: startMode)
        present(d, replacing: replacing)
    }

    private func place(_ window: NSWindow) {
        cascadePoint = window.cascadeTopLeft(from: documents.count > 1 ? cascadePoint : .zero)
    }

    func documentClosed(_ d: Document) { documents.removeAll { $0 === d } }

    private func activate() {
        if #available(macOS 14, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
    }

    func handle(link: URL, from: Document? = nil, newWindow: Bool = false) {
        guard link.isFileURL else { NSWorkspace.shared.open(link); return }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: link.path, isDirectory: &isDir) else { NSSound.beep(); return }
        if !isDir.boolValue && mdExtensions.contains(link.pathExtension.lowercased()) {
            open(link, anchor: link.fragment(percentEncoded: false), from: from, newWindow: newWindow); return
        }
        if isRunnable(link) { NSWorkspace.shared.activateFileViewerSelecting([link]) }   // reveal, never launch
        else { NSWorkspace.shared.open(link) }
    }

    /// Programs, scripts, bundles, disk images and installer packages are revealed in Finder instead of opened.
    private func isRunnable(_ url: URL) -> Bool {
        guard let type = (try? url.resourceValues(forKeys: [.contentTypeKey]))?.contentType else { return true }
        var risky: [UTType] = [.executable, .application, .bundle, .diskImage, .shellScript, .appleScript, .osaScript]
        if let pkg = UTType("com.apple.installer-package-archive") { risky.append(pkg) }
        return risky.contains { type.conforms(to: $0) }
    }

    // MARK: Editor hand-off

    func editorURL() -> URL? {
        let fm = FileManager.default
        if let name = Prefs.editorApp, !name.isEmpty {
            if name.hasPrefix("/"), fm.fileExists(atPath: name) { return URL(fileURLWithPath: name) }
            if let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) { return u }
            for dir in ["/Applications", NSHomeDirectory() + "/Applications", "/System/Applications"] {
                let p = "\(dir)/\(name).app"
                if fm.fileExists(atPath: p) { return URL(fileURLWithPath: p) }
            }
        }
        for p in ["/Applications/Visual Studio Code.app", "/Applications/Cursor.app", "/Applications/Zed.app",
                  "/Applications/Sublime Text.app", "/Applications/BBEdit.app", "/Applications/Nova.app",
                  "/System/Applications/TextEdit.app"] where fm.fileExists(atPath: p) {
            return URL(fileURLWithPath: p)
        }
        return NSWorkspace.shared.urlForApplication(toOpen: .plainText)
    }

    func edit(_ url: URL) {
        guard let app = editorURL() else { NSSound.beep(); return }
        NSWorkspace.shared.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
    }

    // MARK: Actions

    @objc func openDocument(_ sender: Any?) { showOpenPanel() }
    @objc func openRecentItem(_ sender: NSMenuItem) { if let u = sender.representedObject as? URL { open(u) } }
    @objc func clearRecent(_ sender: Any?) { NSDocumentController.shared.clearRecentDocuments(nil) }
    @objc func setDefaultApp(_ sender: Any?) {
        setAsDefaultHandler { summary in
            let a = NSAlert(); a.messageText = "Default app for Markdown"; a.informativeText = summary; a.runModal()
        }
    }
    @objc func zoomIn(_ sender: Any?) { setZoom(min(3, Prefs.zoom + 0.1)) }
    @objc func zoomOut(_ sender: Any?) { setZoom(max(0.5, Prefs.zoom - 0.1)) }
    @objc func actualSize(_ sender: Any?) { setZoom(1) }
    @objc func appearanceSystem(_ sender: Any?) { setAppearance("system") }
    @objc func appearanceLight(_ sender: Any?) { setAppearance("light") }
    @objc func appearanceDark(_ sender: Any?) { setAppearance("dark") }

    private func setZoom(_ z: CGFloat) {
        Prefs.zoom = (z * 10).rounded() / 10
        documents.forEach { $0.webView.pageZoom = Prefs.zoom }
    }
    private func setAppearance(_ a: String) {
        Prefs.appearance = a
        settingsChanged()
    }

    func showOpenPanel() {
        let p = NSOpenPanel()
        p.allowedContentTypes = [markdownType, .plainText, .text]
        p.allowsMultipleSelection = true
        p.canChooseDirectories = false
        p.message = "Choose a Markdown file"
        activate()
        if p.runModal() == .OK { p.urls.forEach { open($0) } }
    }

    // MARK: Menu

    func menuNeedsUpdate(_ menu: NSMenu) {
        guard menu === recentMenu else { return }
        menu.removeAllItems()
        let urls = NSDocumentController.shared.recentDocumentURLs
        for u in urls {
            let item = NSMenuItem(title: u.lastPathComponent, action: #selector(openRecentItem(_:)), keyEquivalent: "")
            item.representedObject = u
            item.toolTip = u.path
            item.image = NSWorkspace.shared.icon(forFile: u.path); item.image?.size = NSSize(width: 16, height: 16)
            menu.addItem(item)
        }
        if urls.isEmpty { menu.addItem(withTitle: "No Recent Documents", action: nil, keyEquivalent: "") }
        menu.addItem(.separator())
        menu.addItem(withTitle: "Clear Menu", action: #selector(clearRecent(_:)), keyEquivalent: "")
    }


    private func buildMenu() {
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command]) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            return i
        }
        let main = NSMenu()

        let appMenu = NSMenu(title: appName)
        appMenu.addItem(item("About \(appName)", #selector(NSApplication.orderFrontStandardAboutPanel(_:))))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Settings…", #selector(showSettings(_:)), ","))
        appMenu.addItem(item("Check for Updates…", #selector(checkForUpdates(_:))))
        appMenu.addItem(item("Make \(appName) the Default for Markdown", #selector(setDefaultApp(_:))))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Hide \(appName)", #selector(NSApplication.hide(_:)), "h"))
        appMenu.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
        appMenu.addItem(item("Show All", #selector(NSApplication.unhideAllApplications(_:))))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Quit \(appName)", #selector(NSApplication.terminate(_:)), "q"))
        let appItem = NSMenuItem(); appItem.submenu = appMenu; main.addItem(appItem)

        let file = NSMenu(title: "File")
        file.addItem(item("New", #selector(newDocument(_:)), "n"))
        file.addItem(item("New Window", #selector(newWindow(_:)), "n", [.command, .shift]))
        file.addItem(item("Open…", #selector(openDocument(_:)), "o"))
        func page(_ title: String, _ name: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command]) -> NSMenuItem {
            let i = item(title, #selector(Document.pageCommand(_:)), key, mods); i.representedObject = name; return i
        }
        file.addItem(page("Quick Open…", "quickOpen", "t"))
        let recent = NSMenu(title: "Open Recent"); recent.delegate = self; recentMenu = recent
        let recentItem = NSMenuItem(title: "Open Recent", action: nil, keyEquivalent: ""); recentItem.submenu = recent
        file.addItem(recentItem)
        file.addItem(.separator())
        file.addItem(item("Close", #selector(NSWindow.performClose(_:)), "w"))
        file.addItem(item("Save", #selector(Document.saveDocument(_:)), "s"))
        file.addItem(item("Reload", #selector(Document.reloadDocument(_:)), "r"))
        file.addItem(.separator())
        file.addItem(item("Open in External Editor", #selector(Document.editInEditor(_:)), "e", [.command, .option]))
        file.addItem(item("Reveal in Finder", #selector(Document.revealInFinder(_:)), "r", [.command, .option]))
        file.addItem(item("Copy Path", #selector(Document.copyPath(_:)), "c", [.command, .option]))
        file.addItem(.separator())
        file.addItem(item("Export as HTML…", #selector(Document.exportHTML(_:)), "e", [.command, .shift]))
        file.addItem(item("Export as PDF…", #selector(Document.exportPDF(_:)), "p", [.command, .shift]))
        file.addItem(page("Export as Word…", "exportDOCX"))
        file.addItem(page("Version History…", "history"))
        file.addItem(item("Print…", #selector(Document.printDocument(_:)), "p"))
        let fileItem = NSMenuItem(); fileItem.submenu = file; main.addItem(fileItem)

        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(item("Undo", Selector(("undo:")), "z"))
        editMenu.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
        editMenu.addItem(.separator())
        editMenu.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
        editMenu.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
        editMenu.addItem(page("Copy as Rich Text", "copyRich", "c", [.command, .option, .shift]))
        editMenu.addItem(page("Copy as HTML", "copyHTML"))
        editMenu.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
        editMenu.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))
        editMenu.addItem(.separator())
        editMenu.addItem(item("Find…", #selector(Document.findInPage(_:)), "f"))
        editMenu.addItem(item("Find Next", #selector(Document.findNext(_:)), "g"))
        editMenu.addItem(item("Find Previous", #selector(Document.findPrevious(_:)), "g", [.command, .shift]))
        let editMenuItem = NSMenuItem(); editMenuItem.submenu = editMenu; main.addItem(editMenuItem)

        let format = NSMenu(title: "Format")
        for (title, name, key, mods) in [("Bold", "bold", "b", NSEvent.ModifierFlags.command), ("Italic", "italic", "i", .command),
                                         ("Strikethrough", "strike", "x", [.command, .shift]), ("Inline Code", "code", "j", .command),
                                         ("Link", "link", "k", .command), ("-", "", "", []),
                                         ("Heading", "heading", "h", [.command, .shift]), ("Bulleted List", "ul", "8", [.command, .shift]),
                                         ("Numbered List", "ol", "7", [.command, .shift]), ("Task List", "task", "l", [.command, .shift]),
                                         ("Quote", "quote", "'", .command), ("-", "", "", []),
                                         ("Code Block", "codeblock", "c", [.command, .shift]), ("Table", "table", "t", [.command, .option]),
                                         ("Divider", "hr", "", [])] {
            if title == "-" { format.addItem(.separator()); continue }
            let i = item(title, #selector(Document.formatText(_:)), key, mods); i.representedObject = name
            format.addItem(i)
        }
        let formatItem = NSMenuItem(); formatItem.submenu = format; main.addItem(formatItem)

        let view = NSMenu(title: "View")
        view.addItem(item("Read", #selector(Document.modeRead(_:)), "1"))
        view.addItem(item("Split", #selector(Document.modeSplit(_:)), "2"))
        view.addItem(item("Edit", #selector(Document.modeEdit(_:)), "3"))
        view.addItem(item("Toggle Editing", #selector(Document.toggleEditing(_:)), "e"))
        view.addItem(.separator())
        view.addItem(item("Back", #selector(Document.goBack(_:)), "["))
        view.addItem(item("Forward", #selector(Document.goForward(_:)), "]"))
        view.addItem(.separator())
        view.addItem(item("Toggle Outline", #selector(Document.toggleOutline(_:)), "o", [.command, .shift]))
        view.addItem(.separator())
        view.addItem(item("Actual Size", #selector(actualSize(_:)), "0"))
        view.addItem(item("Zoom In", #selector(zoomIn(_:)), "+"))
        view.addItem(item("Zoom Out", #selector(zoomOut(_:)), "-"))
        view.addItem(.separator())
        let appearance = NSMenu(title: "Appearance")
        for (title, key, sel) in [("System", "system", #selector(appearanceSystem(_:))), ("Light", "light", #selector(appearanceLight(_:))), ("Dark", "dark", #selector(appearanceDark(_:)))] {
            let i = item(title, sel, ""); i.state = Prefs.appearance == key ? .on : .off
            appearanceItems[key] = i; appearance.addItem(i)
        }
        let appearanceItem = NSMenuItem(title: "Appearance", action: nil, keyEquivalent: ""); appearanceItem.submenu = appearance
        view.addItem(appearanceItem)
        view.addItem(.separator())
        view.addItem(item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
        let viewItem = NSMenuItem(); viewItem.submenu = view; main.addItem(viewItem)

        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
        windowMenu.addItem(item("Zoom", #selector(NSWindow.performZoom(_:))))
        windowMenu.addItem(.separator())
        windowMenu.addItem(item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))))
        let windowItem = NSMenuItem(); windowItem.submenu = windowMenu; main.addItem(windowItem)
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = main
    }
}

// MARK: - Version history

/// Earlier saved versions of each file, kept locally under Application Support (never synced or sent anywhere).
enum History {
    static let keepCount = 30
    static func folder(for url: URL) -> URL {
        let digest = SHA256.hash(data: Data(url.path.utf8)).prefix(10).map { String(format: "%02x", $0) }.joined()
        return Prefs.support.appendingPathComponent("history/\(digest)", isDirectory: true)
    }
    private static func files(for url: URL) -> [URL] {
        ((try? FileManager.default.contentsOfDirectory(at: folder(for: url), includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "md" }.sorted { $0.lastPathComponent > $1.lastPathComponent }      // newest first
    }
    static func keep(_ text: String, for url: URL) {
        guard !text.isEmpty else { return }
        let dir = folder(for: url), existing = files(for: url)
        if let newest = existing.first, (try? String(contentsOf: newest, encoding: .utf8)) == text { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? url.path.write(to: dir.appendingPathComponent("source.txt"), atomically: true, encoding: .utf8)
        try? text.write(to: dir.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000)).md"), atomically: true, encoding: .utf8)
        for old in files(for: url).dropFirst(keepCount) { try? FileManager.default.removeItem(at: old) }
    }
    static func list(for url: URL) -> [[String: Any]] {
        files(for: url).map { f in
            ["id": f.lastPathComponent, "time": Double(f.deletingPathExtension().lastPathComponent) ?? 0,
             "size": ((try? String(contentsOf: f, encoding: .utf8)) ?? "").count]
        }
    }
    static func text(_ id: String, for url: URL) -> String? {
        guard !id.contains("/"), id.hasSuffix(".md") else { return nil }
        return try? String(contentsOf: folder(for: url).appendingPathComponent(id), encoding: .utf8)
    }
}

// MARK: - Updates

/// Asks GitHub for the latest release at most once a day (Settings can turn this off). With automatic updates on, the new
/// version is downloaded, checked against the release's SHA256SUMS, and swapped in when the app quits.
/// Requests carry nothing but the app's name and version.
enum Updater {
    static let api = URL(string: "https://api.github.com/repos/PoggyBobby/mdview/releases/latest")!
    static let page = URL(string: "https://github.com/PoggyBobby/mdview/releases/latest")!
    static let asset = "MDView-macos.zip"
    static var available: String?
    private static var assets: [String: URL] = [:]
    private static var staged: URL?                 // a verified MDView.app waiting to be swapped in
    private static var relaunch = false
    private static var busy = false
    static var current: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }
    private static let env = ProcessInfo.processInfo.environment
    /// Tests point this at a local file shaped like the GitHub answer.
    private static var feed: URL { env["MDVIEW_UPDATE_FEED"].flatMap(URL.init(string:)) ?? api }
    private static var testing: Bool { env["MDVIEW_UPDATE_TEST"] != nil }
    private static let session = URLSession(configuration: .ephemeral)

    static func isNewer(_ a: String, than b: String) -> Bool { a.compare(b, options: .numeric) == .orderedDescending }

    /// True when this copy of the app can replace itself: a real .app bundle in a folder we may write to.
    static var canInstall: Bool {
        let bundle = Bundle.main.bundleURL
        return bundle.pathExtension == "app" && FileManager.default.isWritableFile(atPath: bundle.deletingLastPathComponent().path)
            && FileManager.default.isWritableFile(atPath: bundle.path)
    }

    private static func request(_ url: URL) -> URLRequest {
        var r = URLRequest(url: url, timeoutInterval: 60)
        r.setValue("mdview/\(current)", forHTTPHeaderField: "User-Agent")
        return r
    }
    private static func log(_ s: String) { if SchemeHandler.debug || testing { fputs("update: \(s)\n", stderr) } }

    static func check(manual: Bool) {
        let now = Date().timeIntervalSince1970
        if !manual && env["MDVIEW_UPDATE_FEED"] == nil {
            guard Prefs.checkUpdates, now - Prefs.d.double(forKey: "lastUpdateCheck") > 86_400 else { return }
        }
        Prefs.d.set(now, forKey: "lastUpdateCheck")
        var req = request(feed); req.timeoutInterval = 15
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        session.dataTask(with: req) { data, _, error in
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            let tag = json?["tag_name"] as? String
            var found: [String: URL] = [:]
            for a in json?["assets"] as? [[String: Any]] ?? [] {
                if let n = a["name"] as? String, let u = (a["browser_download_url"] as? String).flatMap(URL.init(string:)) { found[n] = u }
            }
            DispatchQueue.main.async { checked(latest: tag.map { $0.hasPrefix("v") ? String($0.dropFirst()) : $0 }, assets: found, manual: manual, error: error) }
        }.resume()
    }

    private static func checked(latest: String?, assets found: [String: URL], manual: Bool, error: Error?) {
        log("latest \(latest ?? "unknown"), running \(current)")
        guard let latest, isNewer(latest, than: current) else {
            if manual {
                let a = NSAlert()
                a.messageText = latest == nil ? "Could not check for updates." : "mdview \(current) is the latest version."
                a.informativeText = latest == nil ? (error?.localizedDescription ?? "GitHub did not answer.") : ""
                a.runModal()
            }
            if testing { exit(3) }
            return
        }
        available = latest; assets = found
        if (Prefs.flag("autoUpdate") || testing) && canInstall { download(manual: false) }
        else if manual || latest != Prefs.d.string(forKey: "skippedVersion") { AppDelegate.shared.announceUpdate(latest) }
    }

    /// Downloads the new app, checks it, and leaves it ready to swap in.
    static func download(manual: Bool) {
        guard let version = available, !busy else { return }
        guard canInstall, let zipURL = assets[asset], let sumsURL = assets["SHA256SUMS"] else { NSWorkspace.shared.open(page); return }
        if staged != nil { AppDelegate.shared.announceReady(version); return }
        busy = true
        let fail: (String) -> Void = { why in
            DispatchQueue.main.async {
                busy = false; log("failed: \(why)")
                if testing { exit(4) }
                if manual { let a = NSAlert(); a.messageText = "The update could not be installed."; a.informativeText = why; a.runModal() }
            }
        }
        session.dataTask(with: request(sumsURL)) { sumsData, _, _ in
            guard let sums = sumsData.flatMap({ String(data: $0, encoding: .utf8) }) else { fail("the checksum list could not be downloaded"); return }
            session.dataTask(with: request(zipURL)) { zip, _, _ in
                guard let zip, !zip.isEmpty else { fail("the download did not complete"); return }
                let digest = SHA256.hash(data: zip).map { String(format: "%02x", $0) }.joined()
                let listed = sums.split(whereSeparator: \.isNewline).contains { line in
                    let parts = line.split(separator: " ", omittingEmptySubsequences: true)
                    return parts.count == 2 && parts[0].lowercased() == digest && parts[1].trimmingCharacters(in: CharacterSet(charactersIn: "*")) == asset
                }
                guard listed else { fail("the download does not match the release checksum"); return }
                let dir = Prefs.support.appendingPathComponent("update/\(version)", isDirectory: true)
                try? FileManager.default.removeItem(at: dir)
                do {
                    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                    try zip.write(to: dir.appendingPathComponent(asset))
                } catch { fail(error.localizedDescription); return }
                guard run("/usr/bin/ditto", ["-x", "-k", dir.appendingPathComponent(asset).path, dir.path]) else { fail("the download could not be unpacked"); return }
                let app = dir.appendingPathComponent("MDView.app")
                let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist"))
                guard info?["CFBundleIdentifier"] as? String == Bundle.main.bundleIdentifier, info?["CFBundleShortVersionString"] as? String == version,
                      run("/usr/bin/codesign", ["--verify", "--deep", app.path]) else { fail("the downloaded app did not pass verification"); return }
                DispatchQueue.main.async {
                    busy = false; staged = app
                    log("staged \(version)")
                    if testing { NSApp.terminate(nil) } else { AppDelegate.shared.announceReady(version) }
                }
            }.resume()
        }.resume()
    }

    private static func run(_ tool: String, _ args: [String]) -> Bool {
        let p = Process(); p.executableURL = URL(fileURLWithPath: tool); p.arguments = args
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return false }
        p.waitUntilExit()
        return p.terminationStatus == 0
    }

    /// "Restart to update": quit (unsaved documents still ask first), swap, and open the new version.
    static func installNow() {
        guard staged != nil else { download(manual: true); return }
        relaunch = true
        NSApp.terminate(nil)
    }

    /// Called as the app quits. A small detached script waits for this process to end, swaps the app, and re-registers it.
    static func installOnQuit() {
        guard let staged, canInstall else { return }
        let dest = Bundle.main.bundleURL.path
        let script = """
        while kill -0 "$1" 2>/dev/null; do sleep 0.2; done
        old="$3.previous"; rm -rf "$old"
        if mv "$3" "$old"; then
          if /usr/bin/ditto "$2" "$3"; then rm -rf "$old"; else rm -rf "$3"; mv "$old" "$3"; fi
        fi
        /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$3" >/dev/null 2>&1
        /usr/bin/pluginkit -a "$3/Contents/PlugIns/MDViewQuickLook.appex" >/dev/null 2>&1
        rm -rf "$(dirname "$2")"
        if [ "$4" = 1 ]; then /usr/bin/open "$3"; fi
        """
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", "(\(script)\n) >/dev/null 2>&1 &", "mdview-update", String(ProcessInfo.processInfo.processIdentifier), staged.path, dest, relaunch ? "1" : "0"]
        try? p.run()
    }
}

// MARK: - Default-handler registration

func setAsDefaultHandler(completion: @escaping (String) -> Void) {
    let appURL = Bundle.main.bundleURL
    var types = Set<UTType>([markdownType])
    for ext in mdExtensions { if let t = UTType(filenameExtension: ext) { types.insert(t) } }
    let group = DispatchGroup()
    var failures: [String] = []
    for t in types {
        group.enter()
        NSWorkspace.shared.setDefaultApplication(at: appURL, toOpen: t) { err in
            if let err { failures.append("\(t.identifier): \(err.localizedDescription)") }
            group.leave()
        }
    }
    group.notify(queue: .main) {
        let now = NSWorkspace.shared.urlForApplication(toOpen: markdownType)?.path ?? "none"
        var s = "Default app for .md is now: \(now)"
        if !failures.isEmpty { s += "\nFailed: " + failures.joined(separator: "; ") }
        completion(s)
    }
}

// MARK: - Entry point

let cli = CommandLine.arguments
if cli.contains("--help") || cli.contains("-h") {
    print("""
    MDView — a lightweight Markdown viewer and editor
    usage: MDView [file.md ...]
           MDView --set-default          make MDView the default app for Markdown files
           MDView --which                print the current default app for Markdown
           MDView --snapshot OUT file.md render file.md to OUT (.png, .pdf or .html) and exit
           MDView --self-test DIR        check the save, close and quit dialogs using files in DIR, then exit
    """)
    exit(0)
}
if cli.contains("--set-default") {
    setAsDefaultHandler { s in print(s); exit(s.contains("Failed") ? 1 : 0) }
    RunLoop.main.run()
}
if cli.contains("--which") {
    print(NSWorkspace.shared.urlForApplication(toOpen: markdownType)?.path ?? "none"); exit(0)
}

Template.userCSS = { (try? String(contentsOf: Prefs.customCSS, encoding: .utf8)) ?? "" }

let app = NSApplication.shared
let delegate = AppDelegate()
AppDelegate.shared = delegate
app.delegate = delegate
app.run()
