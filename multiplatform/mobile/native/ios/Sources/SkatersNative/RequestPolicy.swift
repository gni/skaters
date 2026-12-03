import Foundation

internal enum SessionPolicy: Equatable {
    case publicRequest, establish, bootstrap, bound, refresh, end
}

internal enum RequestPolicy {
    private struct Rule {
        let methods: Set<String>
        let path: NSRegularExpression
        let policy: SessionPolicy
        let queryAllowed: Bool
        let meetupRoute: Bool

        init(_ methods: String, _ path: String, _ policy: SessionPolicy = .bound,
             query: Bool = false, meetupRoute: Bool = false) {
            self.methods = Set(methods.split(separator: "|").map(String.init))
            // Expressions are fixed native source constants, never user input.
            self.path = try! NSRegularExpression(pattern: "/api/" + path)
            self.policy = policy
            self.queryAllowed = query
            self.meetupRoute = meetupRoute
        }
    }

    private static let id = "([0-9]+)"
    private static let rules: [Rule] = [
        Rule("GET", "capabilities", .publicRequest),
        Rule("POST", "auth/(?:login|register)", .establish),
        Rule("POST", "auth/password-reset/(?:request|confirm)", .publicRequest),
        Rule("GET", "users/me", .bootstrap),
        Rule("GET", "users/session"),
        Rule("POST", "users/me/(?:delete|export)"),
        Rule("POST", "auth/refresh", .refresh),
        Rule("POST", "auth/logout", .end),
        Rule("POST", "auth/(?:logout-all|change-password|reauthenticate)"),
        Rule("GET", "auth/(?:email-verification|email-change)/status"),
        Rule("POST", "auth/(?:email-verification|email-change)/(?:request|confirm)"),
        Rule("GET", "admin/skateparks/(?:pending|corrections)", query: true),
        Rule("POST", "admin/skateparks/corrections/\(id)/resolve"),
        Rule("DELETE", "admin/skateparks/\(id)/pending"),
        Rule("PATCH", "admin/skateparks/\(id)/status"),
        Rule("GET", "friends/(?:blocks)?", query: true),
        Rule("PUT", "friends/(?:accept|blocks)/\(id)"),
        Rule("POST", "friends/reports/\(id)"),
        Rule("DELETE", "friends/(?:blocks|friendship|request)/\(id)"),
        Rule("POST", "friends/request"),
        Rule("DELETE", "friends/request/\(id)/cancel"),
        Rule("GET", "guardians", query: true),
        Rule("POST", "guardians/(?:check-in|claim|confirm|invite)"),
        Rule("DELETE", "guardians/\(id)"),
        Rule("POST|DELETE", "location/share/\(id)"),
        Rule("GET", "location/share/\(id)/revision"),
        Rule("GET", "location/viewers", query: true),
        Rule("GET|PUT|DELETE", "meetups/\(id)"),
        Rule("GET", "meetups/\(id)/revision"),
        Rule("POST", "meetups/\(id)/route", query: true, meetupRoute: true),
        Rule("GET", "rides", query: true),
        Rule("POST", "rides"),
        Rule("GET", "rides/\(id)"),
        Rule("PATCH", "rides/\(id)"),
        Rule("DELETE", "rides/\(id)"),
        Rule("GET", "skateparks/", .publicRequest, query: true),
        Rule("GET", "skateparks/countries", .publicRequest),
        Rule("GET", "skateparks/(?:search|clusters)", .publicRequest, query: true),
        Rule("GET", "skateparks/\(id)", .publicRequest),
        Rule("POST", "skateparks/"),
        Rule("POST", "skateparks/\(id)/(?:checkin|route|corrections)"),
        Rule("GET", "skateparks/\(id)/checkins", query: true),
        Rule("DELETE", "skateparks/checkins/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"),
        Rule("PUT", "users/me"),
        Rule("GET", "users/me/(?:favorite-parks|logbook|park-activity)", query: true),
        Rule("PUT|DELETE", "users/me/favorite-parks/\(id)")
    ]

    private static func validQuery(_ query: String) -> Bool {
        let bytes = Array(query.utf8)
        guard !bytes.isEmpty else { return false }
        func hexadecimal(_ byte: UInt8) -> Bool {
            (48...57).contains(byte) || (65...70).contains(byte) || (97...102).contains(byte)
        }
        var index = 0
        while index < bytes.count {
            if bytes[index] == 37 {
                guard index + 2 < bytes.count, hexadecimal(bytes[index + 1]), hexadecimal(bytes[index + 2]) else { return false }
                index += 3
            } else {
                index += 1
            }
        }
        return true
    }

    static func authorize(method: String, target: String) throws -> SessionPolicy {
        guard target.utf8.count <= 4096, target.hasPrefix("/api/"),
              target.utf8.allSatisfy({ (33...126).contains($0) && $0 != 92 && $0 != 35 }) else {
            throw NativeServiceError.invalidRequest
        }
        let parts = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        let path = String(parts[0])
        let query = parts.count == 2 ? String(parts[1]) : nil
        guard !path.contains("%"), !path.contains(";"),
              !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else {
            throw NativeServiceError.invalidRequest
        }
        let range = NSRange(path.startIndex..<path.endIndex, in: path)
        for rule in rules where rule.methods.contains(method) {
            guard let match = rule.path.firstMatch(in: path, range: range), match.range == range else { continue }
            var validIDs = true
            for index in 1..<match.numberOfRanges {
                guard let idRange = Range(match.range(at: index), in: path),
                      let value = Int64(path[idRange]), value > 0 else {
                    validIDs = false
                    break
                }
            }
            if !validIDs { continue }
            if let query = query {
                guard rule.queryAllowed, validQuery(query) else { throw NativeServiceError.invalidRequest }
            }
            if rule.meetupRoute && query != "pin=own" && query != "pin=friend" {
                throw NativeServiceError.invalidRequest
            }
            return rule.policy
        }
        throw NativeServiceError.invalidRequest
    }

    static func invalidatesSession(_ path: String) -> Bool {
        ["/api/auth/logout", "/api/auth/logout-all", "/api/auth/change-password", "/api/users/me/delete"].contains(path)
    }

    static func requiresShareRevision(method: String, path: String) -> Bool {
        (method == "POST" && path.hasPrefix("/api/location/share/")) ||
        (method == "PUT" && path.hasPrefix("/api/meetups/"))
    }
}
