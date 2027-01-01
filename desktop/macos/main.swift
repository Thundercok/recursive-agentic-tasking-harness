import AppKit
import WebKit

// RAT Desk: a native macOS window (WKWebView) around the local Web Desk server.
// It starts the server only when nothing answers on the port, and on quit stops
// only a server it started itself.

let logDir = (NSHomeDirectory() as NSString).appendingPathComponent(".local/state/rat")
let logPath = (logDir as NSString).appendingPathComponent("desktop-app.log")

func logLine(_ message: String) {
    try? FileManager.default.createDirectory(atPath: logDir, withIntermediateDirectories: true)
    let stamp = ISO8601DateFormatter().string(from: Date())
    let line = "[\(stamp)] RAT Desk.app: \(message)\n"
    if let handle = FileHandle(forWritingAtPath: logPath) {
        handle.seekToEndOfFile()
        handle.write(line.data(using: .utf8)!)
        handle.closeFile()
    } else {
        try? line.write(toFile: logPath, atomically: true, encoding: .utf8)
    }
}

func shellQuote(_ s: String) -> String {
    return "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

// ---------------------------------------------------------------- server

enum Health { case up, down }

final class ServerSupervisor {
    let root: String
    let port: Int
    let baseURL: String
    private(set) var startedByApp = false
    private var serverPID: pid_t = 0
    private var startedViaTerminal = false

    init() {
        let env = ProcessInfo.processInfo.environment
        let defaults = UserDefaults.standard
        root = env["RAT_DESK_ROOT"] ?? defaults.string(forKey: "RepoRoot") ?? BuildConfig.repoRoot
        port = Int(env["RAT_DESK_PORT"] ?? "") ?? (defaults.object(forKey: "Port") as? Int) ?? 3000
        baseURL = "http://127.0.0.1:\(port)"
    }

    var deskURL: URL {
        if let token = apiToken(), !token.isEmpty,
           let encoded = token.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed),
           let url = URL(string: "\(baseURL)/#token=\(encoded)") {
            return url
        }
        return URL(string: baseURL)!
    }

    private func apiToken() -> String? {
        let path = (root as NSString).appendingPathComponent(".env.local")
        guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { return nil }
        for raw in text.split(separator: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard line.hasPrefix("RAT_API_TOKEN=") else { continue }
            var value = String(line.dropFirst("RAT_API_TOKEN=".count))
            value = value.trimmingCharacters(in: CharacterSet(charactersIn: " \r\t\"'"))
            return value
        }
        return nil
    }

    /// Any HTTP answer means the server runs: with an API token set, /api/health answers 401.
    func health() -> Health {
        var request = URLRequest(url: URL(string: "\(baseURL)/api/health")!)
        request.timeoutInterval = 1.5
        let sem = DispatchSemaphore(value: 0)
        var result = Health.down
        let task = URLSession.shared.dataTask(with: request) { _, response, error in
            if response is HTTPURLResponse { result = .up }
            sem.signal()
        }
        task.resume()
        _ = sem.wait(timeout: .now() + 3)
        return result
    }

    private func canReadRepo() -> Bool {
        for rel in ["server.ts", "node_modules/tsx/dist/cli.mjs"] {
            let path = (root as NSString).appendingPathComponent(rel)
            guard let handle = FileHandle(forReadingAtPath: path) else { return false }
            let data = handle.readData(ofLength: 1)
            handle.closeFile()
            if data.isEmpty { return false }
        }
        return true
    }

    private func newestModification(under paths: [String]) -> Date {
        var newest = Date.distantPast
        let fm = FileManager.default
        for p in paths {
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: p, isDirectory: &isDir) else { continue }
            if !isDir.boolValue {
                if let d = (try? fm.attributesOfItem(atPath: p))?[.modificationDate] as? Date, d > newest { newest = d }
                continue
            }
            guard let walker = fm.enumerator(atPath: p) else { continue }
            for case let sub as String in walker {
                let full = (p as NSString).appendingPathComponent(sub)
                if let d = (try? fm.attributesOfItem(atPath: full))?[.modificationDate] as? Date, d > newest { newest = d }
            }
        }
        return newest
    }

    private func frontendIsStale() -> Bool {
        let index = (root as NSString).appendingPathComponent("dist-web/index.html")
        guard let built = (try? FileManager.default.attributesOfItem(atPath: index))?[.modificationDate] as? Date else { return true }
        let sources = ["src", "public", "index.html", "vite.config.ts", "package.json", "bun.lock", "package-lock.json"]
            .map { (root as NSString).appendingPathComponent($0) }
        return newestModification(under: sources) > built
    }

    private let toolPath = [
        "\(NSHomeDirectory())/.nvm/versions/node/v22.24.0/bin",
        "/opt/homebrew/bin", "/usr/local/bin",
        "\(NSHomeDirectory())/.bun/bin", "\(NSHomeDirectory())/.local/bin",
        "\(NSHomeDirectory())/.nvm/versions/node/v20.18.0/bin",
        "/usr/bin", "/bin", "/usr/sbin", "/sbin",
    ].joined(separator: ":")

    private func findTool(_ name: String) -> String? {
        for dir in toolPath.split(separator: ":") {
            let p = "\(dir)/\(name)"
            if FileManager.default.isExecutableFile(atPath: p) { return p }
        }
        return nil
    }

    /// Runs a shell command in its own process group, output appended to the log. Returns the pid.
    @discardableResult
    private func spawnGroup(_ command: String) -> pid_t {
        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETPGROUP))
        posix_spawnattr_setpgroup(&attr, 0)
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, logPath, O_WRONLY | O_CREAT | O_APPEND, 0o644)
        posix_spawn_file_actions_adddup2(&actions, 1, 2)
        posix_spawn_file_actions_addchdir_np(&actions, root)

        var env = ProcessInfo.processInfo.environment
        env["PATH"] = toolPath
        env["NODE_ENV"] = "production"
        env["PORT"] = String(port)
        let envp: [UnsafeMutablePointer<CChar>?] = env.map { strdup("\($0.key)=\($0.value)") } + [nil]
        let argv: [UnsafeMutablePointer<CChar>?] = [strdup("/bin/bash"), strdup("-c"), strdup(command), nil]
        var pid: pid_t = 0
        let rc = posix_spawn(&pid, "/bin/bash", &actions, &attr, argv, envp)
        posix_spawnattr_destroy(&attr)
        posix_spawn_file_actions_destroy(&actions)
        if rc != 0 {
            logLine("posix_spawn failed: \(String(cString: strerror(rc)))")
            return 0
        }
        return pid
    }

    private func buildFrontendIfNeeded(status: (String) -> Void) {
        guard frontendIsStale() else { return }
        let builder: String
        if let bun = findTool("bun") { builder = "\(shellQuote(bun)) run build" }
        else if let npm = findTool("npm") { builder = "\(shellQuote(npm)) run build" }
        else { logLine("dist-web is missing or stale, but neither bun nor npm was found; starting anyway"); return }
        status("Building the Web Desk…")
        logLine("dist-web missing or stale; running \(builder)")
        let pid = spawnGroup("exec \(builder)")
        guard pid > 0 else { return }
        var st: Int32 = 0
        let deadline = Date().addingTimeInterval(300)
        while waitpid(pid, &st, WNOHANG) == 0 && Date() < deadline { usleep(200_000) }
        if waitpid(pid, &st, WNOHANG) == 0 {
            kill(-pid, SIGTERM)
            logLine("frontend build timed out after 5 minutes")
        } else if st != 0 {
            logLine("frontend build failed (status \(st)); starting the server with the existing dist-web")
        }
    }

    private func startDirectly() {
        let tsx = (root as NSString).appendingPathComponent("node_modules/.bin/tsx")
        let server = (root as NSString).appendingPathComponent("server.ts")
        logLine("starting server: NODE_ENV=production PORT=\(port) tsx server.ts")
        serverPID = spawnGroup("exec \(shellQuote(tsx)) \(shellQuote(server))")
        startedByApp = serverPID > 0
    }

    /// Fallback when macOS privacy (TCC) keeps this app from reading ~/Documents:
    /// Terminal has its own access, so let it start the server.
    private func startViaTerminal() {
        let tsx = (root as NSString).appendingPathComponent("node_modules/.bin/tsx")
        let server = (root as NSString).appendingPathComponent("server.ts")
        let cmd = "cd \(shellQuote(root)) && export PATH=\(shellQuote(toolPath)) && NODE_ENV=production PORT=\(port) nohup \(shellQuote(tsx)) \(shellQuote(server)) >>\(shellQuote(logPath)) 2>&1 &"
        let escaped = cmd.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        let script = "tell application \"Terminal\" to do script \"\(escaped)\""
        logLine("cannot read the repo from this app (Documents access?); asking Terminal to start the server")
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        p.arguments = ["-e", script]
        do { try p.run(); p.waitUntilExit() } catch { logLine("osascript failed: \(error)") }
        startedViaTerminal = true
    }

    private func listenerPID() -> pid_t {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        p.arguments = ["-nP", "-t", "-iTCP:\(port)", "-sTCP:LISTEN"]
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return 0 }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        let text = String(data: data, encoding: .utf8) ?? ""
        return pid_t(text.split(separator: "\n").first.flatMap { Int32($0.trimmingCharacters(in: .whitespaces)) } ?? 0)
    }

    /// Returns nil on success, or an error message.
    func ensureRunning(status: @escaping (String) -> Void) -> String? {
        if health() == .up {
            logLine("server already running on port \(port); connecting")
            return nil
        }
        status("Starting the RAT server…")
        let readable = canReadRepo()
        if readable {
            buildFrontendIfNeeded(status: status)
            status("Starting the RAT server…")
            startDirectly()
        } else {
            startViaTerminal()
        }
        if waitForHealth(seconds: readable ? 40 : 60) {
            if startedViaTerminal {
                serverPID = listenerPID()
                startedByApp = serverPID > 0
            }
            logLine("server is up (pid \(serverPID), started by app: \(startedByApp))")
            return nil
        }
        // Direct start failed: maybe access was revoked midway. Try the Terminal route once.
        if readable && !canReadRepo() {
            stopOwnServer()
            startViaTerminal()
            if waitForHealth(seconds: 60) {
                serverPID = listenerPID()
                startedByApp = serverPID > 0
                return nil
            }
        }
        stopOwnServer()
        var why = "The RAT server did not start on port \(port)."
        if !FileManager.default.fileExists(atPath: root) {
            why += "\n\nThe harness folder was not found at \(root). Rebuild the app from the repo with desktop/macos/build.sh."
        } else if !canReadRepo() {
            why += "\n\nRAT Desk could not read \(root). If macOS asked for access to your Documents folder, allow it. You can also allow it in System Settings › Privacy & Security › Files and Folders."
        }
        return why
    }

    private func waitForHealth(seconds: Double) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if health() == .up { return true }
            if startedByApp && serverPID > 0 && !startedViaTerminal {
                var st: Int32 = 0
                if waitpid(serverPID, &st, WNOHANG) == serverPID {
                    logLine("server process exited early (status \(st))")
                    // Give a competing starter a moment, then report.
                    usleep(500_000)
                    return health() == .up
                }
            }
            usleep(250_000)
        }
        return false
    }

    func stopOwnServer() {
        guard startedByApp, serverPID > 0 else { return }
        logLine("stopping the server this app started (pid \(serverPID))")
        if startedViaTerminal {
            kill(serverPID, SIGTERM)
        } else {
            kill(-serverPID, SIGTERM)
        }
        let deadline = Date().addingTimeInterval(6)
        while Date() < deadline && health() == .up { usleep(200_000) }
        if health() == .up {
            if startedViaTerminal { kill(serverPID, SIGKILL) } else { kill(-serverPID, SIGKILL) }
        }
        startedByApp = false
        serverPID = 0
    }

    func logTail(lines: Int = 12) -> String {
        guard let text = try? String(contentsOfFile: logPath, encoding: .utf8) else { return "" }
        return text.split(separator: "\n").suffix(lines).joined(separator: "\n")
    }
}

// ---------------------------------------------------------------- window

final class DeskWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let webView: WKWebView
    let overlay = NSVisualEffectView()
    let spinner = NSProgressIndicator()
    let statusLabel = NSTextField(labelWithString: "Starting RAT Desk…")
    let supervisor: ServerSupervisor
    var loadedOnce = false

    init(supervisor: ServerSupervisor) {
        self.supervisor = supervisor
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 840), configuration: config)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        window.title = "RAT Desk"
        window.minSize = NSSize(width: 720, height: 480)
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        super.init(window: window)
        window.delegate = self
        if !window.setFrameUsingName("RATDeskMainWindow") { window.center() }
        window.setFrameAutosaveName("RATDeskMainWindow")

        let container = NSView(frame: webView.frame)
        webView.translatesAutoresizingMaskIntoConstraints = false
        overlay.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)
        container.addSubview(overlay)
        for v in [webView, overlay] as [NSView] {
            NSLayoutConstraint.activate([
                v.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                v.trailingAnchor.constraint(equalTo: container.trailingAnchor),
                v.topAnchor.constraint(equalTo: container.topAnchor),
                v.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            ])
        }
        overlay.material = .windowBackground
        overlay.state = .active
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.font = .systemFont(ofSize: 14)
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        overlay.addSubview(spinner)
        overlay.addSubview(statusLabel)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: overlay.centerYAnchor, constant: -12),
            statusLabel.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            statusLabel.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 12),
        ])
        spinner.startAnimation(nil)
        window.contentView = container
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        if #available(macOS 13.3, *) { webView.isInspectable = true }
    }

    required init?(coder: NSCoder) { fatalError() }

    // Cmd+W hides the window; the app and its server keep running.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        sender.orderOut(nil)
        return false
    }

    func setStatus(_ text: String) {
        DispatchQueue.main.async { self.statusLabel.stringValue = text }
    }

    func showOverlay(_ show: Bool) {
        overlay.isHidden = !show
        if show { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
    }

    func loadDesk() {
        showOverlay(true)
        setStatus("Loading the Web Desk…")
        webView.load(URLRequest(url: supervisor.deskURL))
    }

    func boot() {
        showOverlay(true)
        DispatchQueue.global(qos: .userInitiated).async {
            let error = self.supervisor.ensureRunning { self.setStatus($0) }
            DispatchQueue.main.async {
                if let error = error {
                    self.showStartupError(error)
                } else {
                    self.loadDesk()
                }
            }
        }
    }

    func showStartupError(_ message: String) {
        showOverlay(true)
        spinner.stopAnimation(nil)
        setStatus("The RAT server could not start")
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "RAT Desk could not start its server"
        let tail = supervisor.logTail()
        alert.informativeText = message + "\n\nLog: \(logPath)" + (tail.isEmpty ? "" : "\n\nLast log lines:\n\(tail)")
        alert.addButton(withTitle: "Try Again")
        alert.addButton(withTitle: "Quit")
        alert.addButton(withTitle: "Show Log")
        if let window = window, window.isVisible {
            alert.beginSheetModal(for: window) { self.handleErrorResponse($0) }
        } else {
            handleErrorResponse(alert.runModal())
        }
    }

    private func handleErrorResponse(_ response: NSApplication.ModalResponse) {
        switch response {
        case .alertFirstButtonReturn:
            boot()
        case .alertSecondButtonReturn:
            NSApp.terminate(nil)
        default:
            NSWorkspace.shared.open(URL(fileURLWithPath: logPath))
            showStartupError("The RAT server is not running.")
        }
    }

    // MARK: navigation

    private func isLocal(_ url: URL?) -> Bool {
        guard let url = url else { return false }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" || scheme == "blob" || scheme == "data" { return true }
        guard scheme == "http" || scheme == "https" else { return false }
        let host = url.host?.lowercased() ?? ""
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        if let url = url, !isLocal(url), let scheme = url.scheme?.lowercased(), scheme != "file" || navigationAction.navigationType == .linkActivated {
            if ["http", "https", "mailto"].contains(scheme) || (scheme == "file" && navigationAction.navigationType == .linkActivated) {
                NSWorkspace.shared.open(url)
                decisionHandler(.cancel)
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        if let http = navigationResponse.response as? HTTPURLResponse,
           let disposition = http.value(forHTTPHeaderField: "Content-Disposition"),
           disposition.lowercased().contains("attachment") {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loadedOnce = true
        showOverlay(false)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        logLine("page load failed: \(error.localizedDescription)")
        showStartupError("The Web Desk page could not be loaded: \(error.localizedDescription)")
    }

    // MARK: downloads

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.canCreateDirectories = true
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        let handler: (NSApplication.ModalResponse) -> Void = { result in
            completionHandler(result == .OK ? panel.url : nil)
        }
        if let window = window { panel.beginSheetModal(for: window, completionHandler: handler) }
        else { handler(panel.runModal()) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        logLine("download failed: \(error.localizedDescription)")
    }

    // MARK: UI delegate

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if isLocal(url) { webView.load(navigationAction.request) }
            else { NSWorkspace.shared.open(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        if let window = window {
            panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
        } else {
            completionHandler(panel.runModal() == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "RAT Desk"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        if let window = window { alert.beginSheetModal(for: window) { _ in completionHandler() } }
        else { alert.runModal(); completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "RAT Desk"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        if let window = window { alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) } }
        else { completionHandler(alert.runModal() == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = "RAT Desk"
        alert.informativeText = prompt
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        let done: (NSApplication.ModalResponse) -> Void = { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
        if let window = window { alert.beginSheetModal(for: window, completionHandler: done) }
        else { done(alert.runModal()) }
    }

    // MARK: menu actions

    @objc func reloadPage(_ sender: Any?) {
        if loadedOnce { webView.reload() } else { boot() }
    }
    @objc func zoomIn(_ sender: Any?) { webView.pageZoom = min(webView.pageZoom + 0.1, 3.0) }
    @objc func zoomOut(_ sender: Any?) { webView.pageZoom = max(webView.pageZoom - 0.1, 0.3) }
    @objc func zoomReset(_ sender: Any?) { webView.pageZoom = 1.0 }
    @objc func goBack(_ sender: Any?) { webView.goBack() }
    @objc func goForward(_ sender: Any?) { webView.goForward() }
}

// ---------------------------------------------------------------- app

final class AppDelegate: NSObject, NSApplicationDelegate {
    let supervisor = ServerSupervisor()
    var controller: DeskWindowController!

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        controller = DeskWindowController(supervisor: supervisor)
        controller.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        logLine("launched (repo \(supervisor.root), port \(supervisor.port))")
        controller.boot()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        controller.window?.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationWillTerminate(_ notification: Notification) {
        supervisor.stopOwnServer()
        logLine("quit")
    }

    @objc func showAbout(_ sender: Any?) {
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationName: "RAT Desk",
            .credits: NSAttributedString(string: "Native window for the RAT Web Desk.\nServer: \(supervisor.baseURL)"),
        ])
    }

    private func item(_ title: String, _ action: Selector?, _ key: String, _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
        i.keyEquivalentModifierMask = mods
        if let target = target { i.target = target }
        return i
    }

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(item("About RAT Desk", #selector(showAbout(_:)), "", [], target: self))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Hide RAT Desk", #selector(NSApplication.hide(_:)), "h"))
        appMenu.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
        appMenu.addItem(item("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Quit RAT Desk", #selector(NSApplication.terminate(_:)), "q"))
        appItem.submenu = appMenu
        main.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(item("Undo", Selector(("undo:")), "z"))
        edit.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
        edit.addItem(.separator())
        edit.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
        edit.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
        edit.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
        edit.addItem(item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]))
        edit.addItem(item("Delete", #selector(NSText.delete(_:)), ""))
        edit.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))
        editItem.submenu = edit
        main.addItem(editItem)

        let viewItem = NSMenuItem()
        let view = NSMenu(title: "View")
        view.addItem(item("Reload", #selector(DeskWindowController.reloadPage(_:)), "r"))
        view.addItem(.separator())
        view.addItem(item("Actual Size", #selector(DeskWindowController.zoomReset(_:)), "0"))
        view.addItem(item("Zoom In", #selector(DeskWindowController.zoomIn(_:)), "+"))
        view.addItem(item("Zoom Out", #selector(DeskWindowController.zoomOut(_:)), "-"))
        view.addItem(.separator())
        view.addItem(item("Back", #selector(DeskWindowController.goBack(_:)), "["))
        view.addItem(item("Forward", #selector(DeskWindowController.goForward(_:)), "]"))
        view.addItem(.separator())
        view.addItem(item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
        viewItem.submenu = view
        main.addItem(viewItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
        windowMenu.addItem(item("Zoom", #selector(NSWindow.performZoom(_:)), ""))
        windowMenu.addItem(.separator())
        windowMenu.addItem(item("Close", #selector(NSWindow.performClose(_:)), "w"))
        windowMenu.addItem(item("Show RAT Desk", #selector(NSApplication.unhide(_:)), ""))
        windowItem.submenu = windowMenu
        main.addItem(windowItem)
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
