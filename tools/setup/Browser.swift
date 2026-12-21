import Foundation

enum Browser: CaseIterable {
    case edge, chrome

    var name: String { self == .edge ? "Microsoft Edge" : "Google Chrome" }
    var bundleID: String { self == .edge ? "com.microsoft.edgemac" : "com.google.Chrome" }
    var extensions: String { self == .edge ? "edge://extensions/" : "chrome://extensions/" }

    static func installed(_ exists: (String) -> Bool) -> [Browser] {
        allCases.filter { exists($0.bundleID) }
    }

    func dashboard(in support: URL) -> URL? {
        // Derive only the ID from the current user's binding. Never open an arbitrary URL.
        struct Host: Decodable { let allowed_origins: [String] }
        let folder = self == .edge ? "Microsoft Edge" : "Google/Chrome"
        let manifest = support.appendingPathComponent(folder)
            .appendingPathComponent("NativeMessagingHosts/com.aeoms.local_update.json")
        guard let data = try? Data(contentsOf: manifest),
              let host = try? JSONDecoder().decode(Host.self, from: data),
              host.allowed_origins.count == 1,
              let origin = host.allowed_origins.first,
              origin.range(of: #"^chrome-extension://[a-p]{32}/\z"#, options: .regularExpression) != nil
        else { return nil }
        return URL(string: origin + "dashboard.html")
    }
}
