import Foundation

internal struct NativeConfig {
    let backend: URL
    let canonicalOrigin: String
    let names: CookieNames

    init(origin: String, cookieName: String) throws {
        guard origin.utf8.count <= 384, origin.utf8.allSatisfy({ (33...126).contains($0) }),
              var components = URLComponents(string: origin), components.scheme == "https",
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.percentEncodedPath.isEmpty || components.percentEncodedPath == "/",
              components.query == nil, components.fragment == nil,
              components.port.map({ (1...65535).contains($0) }) ?? true else {
            throw NativeServiceError.invalidConfiguration
        }
        components.host = host.lowercased()
        if components.port == 443 { components.port = nil }
        components.path = ""
        guard let canonical = components.string else { throw NativeServiceError.invalidConfiguration }
        components.path = "/"
        guard let backend = components.url else { throw NativeServiceError.invalidConfiguration }
        self.backend = backend
        self.canonicalOrigin = canonical
        self.names = try CookieNames(cookieName)
    }

    static func load(bundle: Bundle = .main) throws -> NativeConfig {
        guard let origin = bundle.object(forInfoDictionaryKey: "SkatersBackendOrigin") as? String,
              let cookie = bundle.object(forInfoDictionaryKey: "SkatersCookieName") as? String else {
            throw NativeServiceError.invalidConfiguration
        }
        return try NativeConfig(origin: origin, cookieName: cookie)
    }

    func destination(for target: String) throws -> URL {
        guard let url = URL(string: canonicalOrigin + target),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme == backend.scheme, components.host == backend.host,
              components.port == backend.port, components.user == nil, components.password == nil,
              components.fragment == nil,
              components.percentEncodedPath == String(target.split(separator: "?", maxSplits: 1)[0]) else {
            throw NativeServiceError.invalidRequest
        }
        return url
    }
}

internal func validateJSON(_ data: Data) throws {
    guard String(data: data, encoding: .utf8) != nil else { throw NativeServiceError.invalidRequest }
    _ = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
}

// Contains potentially sensitive request data. Never log or encode for diagnostics.
internal final class NativeRequest {
    let method: String
    let path: String
    let policy: SessionPolicy
    let binding: String?
    let revision: String?
    let body: Data?

    init(method: String, path: String, headers: [String: String], body: String?) throws {
        let policy = try RequestPolicy.authorize(method: method, target: path)
        guard headers.count <= 5,
              headers.allSatisfy({ $0.key.utf8.count <= 64 && $0.value.utf8.count <= 8192 }),
              headers.reduce(0, { $0 + $1.key.utf8.count + $1.value.utf8.count }) <= 8192 else {
            throw NativeServiceError.invalidRequest
        }
        for (name, value) in headers {
            guard value.utf8.allSatisfy({ (32...126).contains($0) }) else { throw NativeServiceError.invalidRequest }
            let valid: Bool
            switch name {
            case "accept": valid = value == "application/json"
            case "content-type": valid = value.components(separatedBy: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() == "application/json"
            case "x-skater-action": valid = value == "1"
            case "x-skater-session": valid = validHex(value, length: 64)
            case "x-skater-share-revision": valid = validHex(value, length: 32)
            default: valid = false
            }
            guard valid else { throw NativeServiceError.invalidRequest }
        }
        let bodyData: Data?
        if let body = body {
            guard method != "GET", method != "HEAD", headers["content-type"] != nil,
                  body.utf8.count <= 512 * 1024 else { throw NativeServiceError.invalidRequest }
            let data = Data(body.utf8)
            try validateJSON(data)
            bodyData = data
        } else {
            bodyData = nil
        }
        let revision = headers["x-skater-share-revision"]
        guard RequestPolicy.requiresShareRevision(method: method, path: path) == (revision != nil) else {
            throw NativeServiceError.invalidRequest
        }
        self.method = method
        self.path = path
        self.policy = policy
        self.binding = headers["x-skater-session"]
        self.revision = revision
        self.body = bodyData
    }
}

internal struct NativeResponse {
    let status: Int
    let headers: [String: String]
    let body: String?
}

internal func unixNow() throws -> Int64 {
    let seconds = Date().timeIntervalSince1970
    guard seconds.isFinite, seconds >= 0, seconds < 253402300800 else {
        throw NativeServiceError.invalidSession
    }
    return Int64(seconds)
}
