import Foundation

internal final class NativeHTTPClient {
    private let config: NativeConfig
    private let transport = RestrictedHTTPTransport(timeout: 30)
    private let allowedResponseHeaders = [
        "content-type", "x-skaters-next-after", "x-skaters-next-before", "x-request-id", "retry-after"
    ]

    init(config: NativeConfig) { self.config = config }

    /// Run only inside the serialized session coordinator.
    func send(_ request: NativeRequest, session: SessionState) throws -> NativeResponse {
        let destination = try config.destination(for: request.path)
        let prepared = try session.prepare(request, now: unixNow())
        do {
            var outgoing = URLRequest(url: destination, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
            outgoing.httpMethod = request.method
            outgoing.httpShouldHandleCookies = false
            prepared.forEach { outgoing.setValue($0.value, forHTTPHeaderField: $0.key) }
            outgoing.setValue("application/json", forHTTPHeaderField: "Accept")
            outgoing.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            if let revision = request.revision {
                outgoing.setValue(revision, forHTTPHeaderField: "X-Skater-Share-Revision")
            }
            if request.method != "GET" && request.method != "HEAD" {
                outgoing.setValue(config.canonicalOrigin, forHTTPHeaderField: "Origin")
                outgoing.setValue("1", forHTTPHeaderField: "X-Skater-Action")
                outgoing.setValue("application/json", forHTTPHeaderField: "Content-Type")
                outgoing.httpBody = request.body
            }
            let result = try transport.execute(outgoing, maximumBytes: 4 * 1024 * 1024)
            let body: String?
            if result.body.isEmpty {
                body = nil
            } else {
                try ResponseHeaders.requireMediaType("application/json", from: result.response)
                try validateJSON(result.body)
                guard let text = String(data: result.body, encoding: .utf8) else {
                    throw NativeServiceError.invalidResponse
                }
                body = text
            }
            let cookies = try ResponseHeaders.cookieFields(from: result.response)
            let bindings = try ResponseHeaders.values("X-Skater-Session", from: result.response)
            let accounts = try ResponseHeaders.values("X-Skaters-Account-Identity", from: result.response)
            let binding = try session.finish(request, status: result.status, cookieFields: cookies,
                                             bindingFields: bindings, accountFields: accounts, now: unixNow())
            var headers: [String: String] = [:]
            for name in allowedResponseHeaders {
                let values = try ResponseHeaders.values(name, from: result.response)
                if values.count == 1, let value = values.first,
                   value.utf8.count <= 4096, value.utf8.allSatisfy({ (32...126).contains($0) }) {
                    headers[name] = value
                }
            }
            if let binding = binding { headers["x-skater-session"] = binding }
            return NativeResponse(status: result.status, headers: headers, body: body)
        } catch {
            session.transportFailed(request)
            throw error
        }
    }
}
