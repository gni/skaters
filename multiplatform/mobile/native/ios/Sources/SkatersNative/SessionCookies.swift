import Foundation

internal func validHex(_ value: String, length: Int) -> Bool {
    value.utf8.count == length && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

private func validAccess(_ value: String) -> Bool {
    let parts = value.split(separator: ".", omittingEmptySubsequences: false)
    return value.utf8.count <= 2048 && parts.count == 3 && parts.allSatisfy { part in
        !part.isEmpty && part.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 }
    }
}

private func validRefresh(_ value: String) -> Bool {
    let parts = value.split(separator: ".", omittingEmptySubsequences: false)
    return parts.count == 2 && parts.allSatisfy { validHex(String($0), length: 64) }
}

internal struct CookieNames {
    let access: String
    let refresh: String

    init(_ access: String) throws {
        guard access.hasPrefix("__Host-"), (8...128).contains(access.utf8.count),
              access.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 }) else {
            throw NativeServiceError.invalidConfiguration
        }
        self.access = access
        self.refresh = access + "_refresh"
    }
}

// Native-only credentials. Do not log, reflect or serialize these objects.
internal final class Credential {
    let value: String
    let expiresAt: Int64

    init(value: String, expiresAt: Int64) {
        self.value = value
        self.expiresAt = expiresAt
    }
}

internal final class SessionCookies {
    private let access: Credential?
    private let refresh: Credential

    init(access: Credential?, refresh: Credential) {
        self.access = access
        self.refresh = refresh
    }

    func refreshRecord(now: Int64) -> String? {
        guard refresh.expiresAt > now else { return nil }
        return "v1\n\(refresh.expiresAt)\n\(refresh.value)"
    }

    func accessIsCurrent(now: Int64) -> Bool {
        guard let access = access else { return false }
        return access.expiresAt > now && refresh.expiresAt > now
    }

    func sameSession(as other: SessionCookies) -> Bool {
        refresh.value.split(separator: ".").first == other.refresh.value.split(separator: ".").first
    }

    func requestHeader(names: CookieNames, now: Int64, includeRefresh: Bool) -> String? {
        guard refresh.expiresAt > now else { return nil }
        var values: [String] = []
        if let access = access, access.expiresAt > now {
            values.append("\(names.access)=\(access.value)")
        }
        if includeRefresh { values.append("\(names.refresh)=\(refresh.value)") }
        return values.isEmpty ? nil : values.joined(separator: "; ")
    }

    static func restore(_ record: String, now: Int64) throws -> SessionCookies {
        let fields = record.split(separator: "\n", omittingEmptySubsequences: false)
        let (maximum, overflow) = now.addingReportingOverflow(604800)
        guard !overflow, now >= 0, record.utf8.count <= 512,
              record.utf8.allSatisfy({ $0 <= 127 }), fields.count == 3, fields[0] == "v1",
              let expiry = Int64(fields[1]), expiry > now, expiry <= maximum,
              validRefresh(String(fields[2])) else { throw NativeServiceError.invalidSession }
        return SessionCookies(access: nil, refresh: Credential(value: String(fields[2]), expiresAt: expiry))
    }
}

internal enum CookieUpdate {
    case unchanged, clear, replace(SessionCookies)
}

private enum ParsedCookie {
    case delete, value(Credential)
}

private func parseCredential(_ attributes: [Substring], value: String, isRefresh: Bool, now: Int64) throws -> ParsedCookie {
    var fields: [String: String] = [:]
    for attribute in attributes {
        let parts = attribute.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        guard let first = parts.first else { throw NativeServiceError.invalidResponse }
        let name = first.trimmingCharacters(in: .whitespaces).lowercased()
        guard !name.isEmpty, fields[name] == nil else { throw NativeServiceError.invalidResponse }
        if name == "secure" || name == "httponly" {
            guard parts.count == 1 else { throw NativeServiceError.invalidResponse }
        }
        fields[name] = parts.count == 2 ? parts[1].trimmingCharacters(in: .whitespaces) : ""
    }
    guard fields["secure"] == "", fields["httponly"] == "", fields["domain"] == nil,
          fields["path"] == "/", let lifetime = fields["max-age"], let age = Int64(lifetime) else {
        throw NativeServiceError.invalidResponse
    }
    if age <= 0 { return .delete }
    let maximum: Int64 = isRefresh ? 604800 : 3600
    let (expiry, overflow) = now.addingReportingOverflow(age)
    guard !overflow, age <= maximum, (isRefresh ? validRefresh(value) : validAccess(value)) else {
        throw NativeServiceError.invalidResponse
    }
    return .value(Credential(value: value, expiresAt: expiry))
}

/// Accept individual Set-Cookie fields from the trusted HTTPS transport only.
internal func readCookieUpdate(_ headers: [String], names: CookieNames, now: Int64) throws -> CookieUpdate {
    guard now >= 0, headers.count <= 32 else { throw NativeServiceError.invalidResponse }
    var access: ParsedCookie?
    var refresh: ParsedCookie?
    for header in headers {
        guard header.utf8.count <= 8192, header.utf8.allSatisfy({ (32...126).contains($0) }) else {
            throw NativeServiceError.invalidResponse
        }
        let parts = header.split(separator: ";", omittingEmptySubsequences: false)
        guard let first = parts.first else { throw NativeServiceError.invalidResponse }
        let pair = first.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        guard pair.count == 2 else { throw NativeServiceError.invalidResponse }
        let name = pair[0].trimmingCharacters(in: .whitespaces)
        if name != names.access && name != names.refresh { continue }
        let value = pair[1].trimmingCharacters(in: .whitespaces)
        let attributes = Array(parts.dropFirst())
        if name == names.access {
            guard access == nil else { throw NativeServiceError.invalidResponse }
            access = try parseCredential(attributes, value: value, isRefresh: false, now: now)
        } else {
            guard refresh == nil else { throw NativeServiceError.invalidResponse }
            refresh = try parseCredential(attributes, value: value, isRefresh: true, now: now)
        }
    }
    switch (access, refresh) {
    case (nil, nil): return .unchanged
    case (.some(.delete), nil), (nil, .some(.delete)), (.some(.delete), .some(.delete)):
        return .clear
    case (.some(.value(let access)), .some(.value(let refresh))):
        return .replace(SessionCookies(access: access, refresh: refresh))
    default: throw NativeServiceError.invalidResponse
    }
}
