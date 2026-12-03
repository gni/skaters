import Foundation

internal enum ResponseHeaders {
    static func values(_ name: String, from response: HTTPURLResponse) throws -> [String] {
        var result: [String] = []
        for (key, value) in response.allHeaderFields {
            guard let key = key as? String, key.caseInsensitiveCompare(name) == .orderedSame else { continue }
            if let value = value as? String {
                result.append(value)
            } else if let values = value as? [String] {
                result.append(contentsOf: values)
            } else {
                throw NativeServiceError.invalidResponse
            }
        }
        return result
    }

    static func cookieFields(from response: HTTPURLResponse) throws -> [String] {
        let raw = try values("Set-Cookie", from: response)
        guard raw.count <= 32 else { throw NativeServiceError.invalidResponse }
        var result: [String] = []
        // Match a cookie boundary, not the comma in an Expires HTTP date.
        // This is restricted to the server's unquoted token-valued cookies.
        let boundary = try NSRegularExpression(pattern: ",\\s*(?=[A-Za-z0-9_-]+=)")
        for field in raw {
            guard field.utf8.count <= 32 * 8192,
                  field.utf8.allSatisfy({ (32...126).contains($0) }) else {
                throw NativeServiceError.invalidResponse
            }
            let range = NSRange(field.startIndex..<field.endIndex, in: field)
            let separated = boundary.stringByReplacingMatches(in: field, range: range, withTemplate: "\n")
            for item in separated.components(separatedBy: "\n") {
                let cookie = item.trimmingCharacters(in: .whitespaces)
                guard !cookie.isEmpty, cookie.utf8.count <= 8192, result.count < 32 else {
                    throw NativeServiceError.invalidResponse
                }
                result.append(cookie)
            }
        }
        return result
    }

    static func requireMediaType(_ expected: String, from response: HTTPURLResponse) throws {
        let fields = try values("Content-Type", from: response)
        guard fields.count == 1,
              fields[0].components(separatedBy: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() == expected else {
            throw NativeServiceError.invalidResponse
        }
    }
}
