// «Consolas de Claude» como app nativa: ventana propia (WKWebView), sin navegador.
// Levanta el servidor Node en segundo plano si no está corriendo y carga la interfaz.
// Cerrar la ventana cierra la app, pero el servidor y las consolas siguen vivos;
// «Apagar plataforma» (Ajustes) apaga el servidor y cierra la app.
import Cocoa
import WebKit
import UserNotifications

// build-app.sh guarda en la app la carpeta donde clonaste el proyecto.
let appHome = (Bundle.main.object(forInfoDictionaryKey: "ConsolasHome") as? String)
  ?? NSString(string: "~/claude-consolas").expandingTildeInPath
let port = ProcessInfo.processInfo.environment["CONSOLAS_PORT"] ?? "4600"
let baseURL = URL(string: "http://127.0.0.1:\(port)/")!

func serverUp() -> Bool {
  var ok = false
  let sem = DispatchSemaphore(value: 0)
  var req = URLRequest(url: baseURL.appendingPathComponent("api/state"))
  req.timeoutInterval = 1
  URLSession.shared.dataTask(with: req) { _, resp, _ in
    ok = (resp as? HTTPURLResponse) != nil
    sem.signal()
  }.resume()
  sem.wait()
  return ok
}

func startServer() {
  let log = "\(appHome)/data/server.log"
  try? FileManager.default.createDirectory(atPath: "\(appHome)/data", withIntermediateDirectories: true)
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/bin/zsh")
  // zsh -l: el servidor (y claude) heredan tu PATH de la shell de inicio.
  p.arguments = ["-l", "-c", "cd '\(appHome)' && PORT=\(port) nohup node server.mjs >> '\(log)' 2>&1 &"]
  p.standardInput = FileHandle.nullDevice
  p.standardOutput = FileHandle.nullDevice
  p.standardError = FileHandle.nullDevice
  try? p.run()
  p.waitUntilExit()
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
  var window: NSWindow!
  var web: WKWebView!

  func applicationDidFinishLaunching(_ n: Notification) {
    buildMenu()
    let nc = UNUserNotificationCenter.current()
    nc.delegate = self
    nc.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    let cfg = WKWebViewConfiguration()
    cfg.userContentController.add(self, name: "consolas")
    cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
    web = WKWebView(frame: .zero, configuration: cfg)
    web.uiDelegate = self
    web.navigationDelegate = self
    web.setValue(false, forKey: "drawsBackground")

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1500, height: 940),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable],
                      backing: .buffered, defer: false)
    window.title = "Consolas de Claude"
    window.backgroundColor = NSColor(red: 0.07, green: 0.08, blue: 0.10, alpha: 1)
    window.contentView = web
    window.center()
    window.setFrameAutosaveName("ConsolasMain")
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)

    web.loadHTMLString("<body style='background:#121419;color:#8b90a0;font:15px -apple-system;display:grid;place-items:center;height:96vh'>Arrancando…</body>", baseURL: nil)
    DispatchQueue.global().async {
      if !serverUp() {
        startServer()
        var up = false
        for _ in 0..<80 { if serverUp() { up = true; break }; usleep(250_000) }
        if !up {
          DispatchQueue.main.async {
            let a = NSAlert()
            a.alertStyle = .critical
            a.messageText = "Consolas de Claude no pudo arrancar"
            a.informativeText = "Revisa el registro en \(appHome)/data/server.log"
            a.runModal()
            NSApp.terminate(nil)
          }
          return
        }
      }
      DispatchQueue.main.async { self.web.load(URLRequest(url: baseURL)) }
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

  // Mensajes de la página: apagado, avisos de «terminó» y número del Dock.
  func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
    if (m.body as? String) == "shutdown" {
      NSApp.dockTile.badgeLabel = nil
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { NSApp.terminate(nil) }
      return
    }
    guard let d = m.body as? [String: Any], let type = d["type"] as? String else { return }
    if type == "badge" {
      let n = (d["count"] as? NSNumber)?.intValue ?? 0
      NSApp.dockTile.badgeLabel = n > 0 ? String(n) : nil
    } else if type == "notify" {
      let c = UNMutableNotificationContent()
      c.title = d["title"] as? String ?? "Consolas de Claude"
      c.body = d["body"] as? String ?? ""
      c.sound = .default
      let id = d["id"] as? String ?? ""
      c.userInfo = ["consoleId": id]
      c.threadIdentifier = id
      UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "\(id)-\(Date().timeIntervalSince1970)", content: c, trigger: nil))
      if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
    }
  }

  // Mostrar el aviso aunque la app esté al frente (la página ya filtra la consola que estás mirando).
  func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification, withCompletionHandler h: @escaping (UNNotificationPresentationOptions) -> Void) {
    h([.banner, .sound])
  }
  // Clic en el aviso → traer la ventana y abrir esa consola.
  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler h: @escaping () -> Void) {
    let id = (r.notification.request.content.userInfo["consoleId"] as? String ?? "").replacingOccurrences(of: "'", with: "")
    DispatchQueue.main.async {
      NSApp.activate(ignoringOtherApps: true)
      self.window?.makeKeyAndOrderFront(nil)
      self.web?.evaluateJavaScript("window.selectConsole && window.selectConsole('\(id)')")
    }
    h()
  }
  // Clic en el Dock con la ventana cerrada/minimizada → mostrarla.
  func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows f: Bool) -> Bool {
    window?.makeKeyAndOrderFront(nil); return true
  }

  // confirm() / alert() de la interfaz.
  func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage msg: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let a = NSAlert(); a.messageText = msg
    a.addButton(withTitle: "Aceptar"); a.addButton(withTitle: "Cancelar")
    a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
  }
  func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage msg: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let a = NSAlert(); a.messageText = msg
    a.beginSheetModal(for: window) { _ in completionHandler() }
  }
  func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText d: String?, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    let a = NSAlert(); a.messageText = p
    let tf = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24)); tf.stringValue = d ?? ""
    a.accessoryView = tf
    a.addButton(withTitle: "Aceptar"); a.addButton(withTitle: "Cancelar")
    a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn ? tf.stringValue : nil) }
  }

  // Enlaces externos (o target=_blank) → navegador por defecto; la app solo muestra la interfaz local.
  func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
    if let u = a.request.url { NSWorkspace.shared.open(u) }
    return nil
  }
  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if let u = a.request.url, let h = u.host, a.navigationType == .linkActivated, !(h == "127.0.0.1" || h == "localhost") {
      NSWorkspace.shared.open(u); decisionHandler(.cancel); return
    }
    decisionHandler(.allow)
  }

  @objc func reload(_ s: Any?) { web.load(URLRequest(url: baseURL)) }
  @objc func zoomIn(_ s: Any?) { web.pageZoom = min(web.pageZoom + 0.1, 2) }
  @objc func zoomOut(_ s: Any?) { web.pageZoom = max(web.pageZoom - 0.1, 0.5) }
  @objc func zoomReset(_ s: Any?) { web.pageZoom = 1 }

  // Menú: sin él no funcionan ⌘C / ⌘V / ⌘A / ⌘Q dentro de la ventana.
  func buildMenu() {
    let main = NSMenu()
    func item(_ menu: NSMenu, _ t: String, _ sel: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) {
      let i = NSMenuItem(title: t, action: sel, keyEquivalent: k); i.keyEquivalentModifierMask = mods; menu.addItem(i)
    }
    let app = NSMenu()
    item(app, "Ocultar Consolas de Claude", #selector(NSApplication.hide(_:)), "h")
    app.addItem(.separator())
    item(app, "Salir (las consolas siguen corriendo)", #selector(NSApplication.terminate(_:)), "q")
    let edit = NSMenu(title: "Edición")
    item(edit, "Deshacer", Selector(("undo:")), "z")
    item(edit, "Rehacer", Selector(("redo:")), "z", [.command, .shift])
    edit.addItem(.separator())
    item(edit, "Cortar", #selector(NSText.cut(_:)), "x")
    item(edit, "Copiar", #selector(NSText.copy(_:)), "c")
    item(edit, "Pegar", #selector(NSText.paste(_:)), "v")
    item(edit, "Seleccionar todo", #selector(NSText.selectAll(_:)), "a")
    let view = NSMenu(title: "Ver")
    item(view, "Recargar", #selector(reload(_:)), "r")
    item(view, "Ampliar", #selector(zoomIn(_:)), "+")
    item(view, "Reducir", #selector(zoomOut(_:)), "-")
    item(view, "Tamaño real", #selector(zoomReset(_:)), "0")
    let win = NSMenu(title: "Ventana")
    item(win, "Minimizar", #selector(NSWindow.performMiniaturize(_:)), "m")
    item(win, "Cerrar", #selector(NSWindow.performClose(_:)), "w")
    for (t, m) in [("Consolas de Claude", app), ("Edición", edit), ("Ver", view), ("Ventana", win)] {
      let top = NSMenuItem(title: t, action: nil, keyEquivalent: ""); top.submenu = m; main.addItem(top)
    }
    NSApp.mainMenu = main
    NSApp.windowsMenu = win
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
