import AppKit

let setup = CommandLine.arguments.dropFirst().first == "--setup"
let workspace = NSWorkspace.shared
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.activate(ignoringOtherApps: true)

func alert(_ title: String, _ detail: String, _ buttons: [String] = ["好"]) -> Int {
    let prompt = NSAlert()
    prompt.messageText = title
    prompt.informativeText = detail
    for title in buttons { prompt.addButton(withTitle: title) }
    return prompt.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
}

let installed = Browser.installed { workspace.urlForApplication(withBundleIdentifier: $0) != nil }
if installed.isEmpty {
    _ = alert("找不到支持的浏览器", "请安装 Google Chrome 或 Microsoft Edge 后再打开 AEOMS。")
    exit(1)
}

var index = 0
if installed.count > 1 {
    index = alert(setup ? "选择加载 AEOMS 的浏览器" : "用哪个浏览器打开 AEOMS？",
                  setup ? "请加载个人「应用程序 → AEOMS → Extension」。如果旧版加载自其他目录，请先停用旧版，再加载新目录。两个浏览器需分别设置。"
                        : "请选择已加载 AEOMS 扩展的浏览器。",
                  installed.map(\.name) + ["取消"])
}
guard installed.indices.contains(index) else { exit(0) }

let browser = installed[index]
let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
guard let url = setup ? URL(string: browser.extensions) : browser.dashboard(in: support),
      let browserApp = workspace.urlForApplication(withBundleIdentifier: browser.bundleID)
else {
    _ = alert("未找到 AEOMS 的连接配置", "请重新运行 macOS 安装包，或从浏览器扩展菜单打开 AEOMS。")
    exit(1)
}
workspace.open([url], withApplicationAt: browserApp, configuration: NSWorkspace.OpenConfiguration()) { _, error in
    if error != nil {
        _ = alert("无法打开 \(browser.name)", "请在浏览器中打开 \(browser.extensions)，检查 AEOMS 是否已加载。")
    }
    app.terminate(nil)
}
app.run()
