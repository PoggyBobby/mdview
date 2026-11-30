import AppKit
import WebKit

/// `MDView --self-test DIR`: opens real windows and clicks through the dialogs that guard unsaved work
/// (close, quit, first save of an untitled document), checking what ends up on disk. Prints one line per check.
enum SelfTest {
    static var running = false
    private static var failures = 0
    private static var dir = URL(fileURLWithPath: NSTemporaryDirectory())
    private static var app: AppDelegate { AppDelegate.shared }
    private static let original = "# Self test\n"

    private static func check(_ name: String, _ ok: Bool) {
        if !ok { failures += 1 }
        print("\(ok ? "ok  " : "FAIL") \(name)")
    }
    private static func finish() -> Never {
        print(failures == 0 ? "SELF-TEST PASS" : "SELF-TEST FAIL (\(failures))")
        exit(failures == 0 ? 0 : 1)
    }
    /// Polls until `condition` holds, in every run loop mode (quitting waits in a modal one).
    private static func wait(_ what: String, _ condition: @escaping () -> Bool, then: @escaping () -> Void) {
        let deadline = Date().addingTimeInterval(15)
        let t = Timer(timeInterval: 0.05, repeats: true) { timer in
            if condition() { timer.invalidate(); then() }
            else if Date() > deadline { timer.invalidate(); check("timed out waiting for \(what)", false); finish() }
        }
        RunLoop.main.add(t, forMode: .common)
    }
    private static func button(_ title: String, in view: NSView?) -> NSButton? {
        guard let view else { return nil }
        if let b = view as? NSButton, b.title == title { return b }
        for sub in view.subviews { if let b = button(title, in: sub) { return b } }
        return nil
    }
    private static func answer(_ d: Document, _ title: String, then: @escaping () -> Void) {
        wait("the sheet on \(d.window.title)", { d.window.attachedSheet != nil }) {
            guard let b = button(title, in: d.window.attachedSheet?.contentView) else { check("sheet has a “\(title)” button", false); finish() }
            b.performClick(nil)
            wait("the sheet to go away", { d.window.attachedSheet == nil }, then: then)
        }
    }
    private static func isOpen(_ d: Document) -> Bool { app.documents.contains { $0 === d } }
    private static func read(_ url: URL) -> String { (try? String(contentsOf: url, encoding: .utf8)) ?? "<unreadable>" }
    private static func type(_ text: String, into d: Document, then: @escaping () -> Void) {
        wait("the page to load", { d.loaded }) {
            let js = "MDV.setMode('edit'); var e = document.getElementById('editor'); e.value += \(Template.jsString(text)); e.dispatchEvent(new Event('input', { bubbles: true })); true"
            d.webView.evaluateJavaScript(js) { _, _ in wait("the window to be marked edited", { d.isEdited }, then: then) }
        }
    }
    private static func openEdited(_ file: URL, then: @escaping (Document) -> Void) {
        app.open(file)
        guard let d = app.documents.first(where: { $0.url?.lastPathComponent == file.lastPathComponent }) else { check("document opened", false); finish() }
        type("EDITED\n", into: d) { then(d) }
    }

    static func run(in folder: URL) {
        running = true
        dir = folder
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("selftest.md")
        try? original.write(to: file, atomically: true, encoding: .utf8)
        closeFlow(file)
    }

    private static func closeFlow(_ file: URL) {
        openEdited(file) { d in
            d.window.performClose(nil)
            answer(d, "Cancel") {
                check("Close on an edited document asks; Cancel keeps the window and the edits", isOpen(d) && d.isEdited)
                d.window.performClose(nil)
                answer(d, "Don’t Save") {
                    wait("the window to close", { !isOpen(d) }) {
                        check("Don’t Save closes and leaves the file as it was", read(file) == original)
                        openEdited(file) { d2 in
                            d2.window.performClose(nil)
                            answer(d2, "Save") {
                                wait("the window to close", { !isOpen(d2) }) {
                                    check("Save writes the edits, then closes", read(file) == original + "EDITED\n")
                                    let real = file.standardizedFileURL.resolvingSymlinksInPath()          // the path the document itself uses
                                    let kept = History.list(for: real).compactMap { $0["id"] as? String }.compactMap { History.text($0, for: real) }
                                    check("The version that was replaced is kept in the history", kept.contains(original))
                                    encodingFlow()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// A Latin-1 file must come back as Latin-1 after an edit.
    private static func encodingFlow() {
        let file = dir.appendingPathComponent("latin1.md")
        try? "caf\u{E9}\n".data(using: .isoLatin1)!.write(to: file)
        openEdited(file) { d in
            d.webView.evaluateJavaScript("MDV.save()") { _, _ in
                wait("the save to land", { !d.isEdited }) {
                    let bytes = (try? Data(contentsOf: file)) ?? Data()
                    check("A Latin-1 file is saved back as Latin-1", bytes == "caf\u{E9}\nEDITED\n".data(using: .isoLatin1)!)
                    d.window.performClose(nil)
                    wait("the window to close", { !isOpen(d) }) { untitledFlow() }
                }
            }
        }
    }

    private static func untitledFlow() {
        let target = dir.appendingPathComponent("from-untitled.md")
        try? FileManager.default.removeItem(at: target)
        setenv("MDVIEW_TEST_SAVE_PATH", target.path, 1)
        app.newDocument(nil)
        guard let d = app.documents.last, d.untitled else { check("New makes an untitled document", false); finish() }
        type("# Fresh\n", into: d) {
            check("An untitled document counts as edited once it has text", d.isEdited)
            d.webView.evaluateJavaScript("MDV.save()") { _, _ in
                wait("the saved file to open", { app.documents.contains { $0.url?.lastPathComponent == "from-untitled.md" } }) {
                    check("Saving an untitled document writes the file and reopens it as that file", read(target) == "# Fresh\n" && !isOpen(d))
                    unsetenv("MDVIEW_TEST_SAVE_PATH")
                    app.documents.first { $0.url?.lastPathComponent == "from-untitled.md" }?.window.close()
                    navigateFlow()
                }
            }
        }
    }

    /// Following a link shows the other note in the same window, with Back and Forward.
    private static func navigateFlow() {
        let a = dir.appendingPathComponent("nav-a.md"), b = dir.appendingPathComponent("nav-b.md")
        try? "[to b](nav-b.md)\n".write(to: a, atomically: true, encoding: .utf8)
        try? "# B\n".write(to: b, atomically: true, encoding: .utf8)
        app.open(a)
        guard let d = app.documents.first(where: { $0.url?.lastPathComponent == "nav-a.md" }) else { check("document opened", false); finish() }
        let showing: (String) -> () -> Bool = { name in { d.loaded && d.url?.lastPathComponent == name } }
        wait("the page to load", { d.loaded }) {
            let before = app.documents.count
            app.open(b, from: d)
            wait("the link to open", showing("nav-b.md")) {
                check("A link to another note opens in the same window", app.documents.count == before)
                d.goBack(nil)
                wait("Back", showing("nav-a.md")) {
                    d.goForward(nil)
                    wait("Forward", showing("nav-b.md")) {
                        check("Back and Forward move between the two notes", true)
                        d.window.close()
                        wait("the window to close", { !isOpen(d) }) { quitFlow() }
                    }
                }
            }
        }
    }

    private static func quitFlow() {
        let file = dir.appendingPathComponent("selftest.md")
        try? original.write(to: file, atomically: true, encoding: .utf8)
        openEdited(file) { d in
            DispatchQueue.main.async { NSApp.terminate(nil) }          // returns only if the quit is cancelled
            answer(d, "Cancel") {
                check("Quit with unsaved edits asks; Cancel keeps the app and the edits", isOpen(d) && d.isEdited)
                finish()
            }
        }
    }
}
