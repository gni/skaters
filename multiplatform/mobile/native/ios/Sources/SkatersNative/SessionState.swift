import Foundation

/// Must be owned by one serialized native session worker.
internal final class SessionState {
    private let names: CookieNames
    private var cookies: SessionCookies?
    private var binding: String?
    private var accountUuid: String?
    private var recordingStartLease: RecordingStartLease?

    init(names: CookieNames, restored: SessionCookies? = nil) {
        self.names = names
        self.cookies = restored
    }

    func clear() {
        recordingStartLease = nil
        cookies = nil
        binding = nil
        accountUuid = nil
    }

    func refreshRecord(now: Int64) -> String? { cookies?.refreshRecord(now: now) }

    /// Only after exclusive host handoff. Preserve native credentials and account identity.
    func resetBindingForBootstrap() {
        recordingStartLease = nil
        binding = nil
    }

    /// For detecting identity loss and stop-only authorization, never draft access.
    func retainedAccountUuid() -> String? { accountUuid }

    /// Read only from the serialized session worker.
    func verifiedAccountUuid(now: Int64) -> String? {
        guard binding != nil, cookies?.accessIsCurrent(now: now) == true else { return nil }
        return accountUuid
    }

    /// Local private recording startup only; never authorize server operations.
    func recordingStartAccountUuid(expectedBinding: String, now: Int64) -> String? {
        let identity = verifiedAccountUuid(now: now)
        guard binding == expectedBinding,
              recordingStartLease?.permits(binding: expectedBinding, verifiedAccountUuid: identity) == true else { return nil }
        return identity
    }

    private func renewRecordingStartLease(now: Int64) {
        recordingStartLease = nil
        guard let binding = binding, let identity = verifiedAccountUuid(now: now) else { return }
        recordingStartLease = try? RecordingStartLease(binding: binding, accountUuid: identity)
    }

    /// Internal location handshake only; call while owning the session worker.
    func locationAccessCookie(expectedBinding: String, now: Int64) throws -> String {
        guard validHex(expectedBinding, length: 64), binding == expectedBinding,
              verifiedAccountUuid(now: now) != nil,
              let cookie = cookies?.requestHeader(names: names, now: now, includeRefresh: false) else {
            throw NativeServiceError.invalidSession
        }
        return cookie
    }

    func validateBinding(_ request: NativeRequest) throws {
        switch request.policy {
        case .publicRequest, .establish: return
        case .bound:
            guard binding != nil else { throw NativeServiceError.invalidSession }
        default: break
        }
        guard request.binding == binding else { throw NativeServiceError.invalidSession }
    }

    func prepare(_ request: NativeRequest, now: Int64) throws -> [String: String] {
        try validateBinding(request)
        if request.policy == .establish || request.policy == .refresh || RequestPolicy.invalidatesSession(request.path) {
            recordingStartLease = nil
        }
        if request.policy == .establish {
            clear()
            return [:]
        }
        if request.policy == .publicRequest { return [:] }
        var headers: [String: String] = [:]
        if let binding = binding { headers["X-Skater-Session"] = binding }
        let includeRefresh = request.policy == .refresh || request.policy == .end
        if let cookie = cookies?.requestHeader(names: names, now: now, includeRefresh: includeRefresh) {
            headers["Cookie"] = cookie
        }
        return headers
    }

    func finish(_ request: NativeRequest, status: Int, cookieFields: [String], bindingFields: [String], accountFields: [String], now: Int64) throws -> String? {
        do {
            return try applyResponse(request, status: status, cookieFields: cookieFields, bindingFields: bindingFields, accountFields: accountFields, now: now)
        } catch {
            clear()
            throw error
        }
    }

    private func applyResponse(_ request: NativeRequest, status: Int, cookieFields: [String], bindingFields: [String], accountFields: [String], now: Int64) throws -> String? {
        let success = (200...299).contains(status)
        let update = try readCookieUpdate(cookieFields, names: names, now: now)
        let invalidates = RequestPolicy.invalidatesSession(request.path)
        let sessionProbe = request.path == "/api/users/session" && request.method == "GET"
        if (request.policy != .publicRequest && (status == 401 || status == 403)) ||
            (sessionProbe && status != 204) ||
            (request.policy == .bootstrap && status != 200) {
            recordingStartLease = nil
        }

        switch (request.policy, success, update) {
        case (.establish, true, .replace(let next)):
            cookies = next
            binding = nil
            accountUuid = nil
        case (.refresh, true, .replace(let next)):
            guard let previous = cookies, previous.sameSession(as: next) else {
                throw NativeServiceError.invalidSession
            }
            cookies = next
        case (_, true, .clear) where invalidates:
            clear()
        case (.refresh, false, .clear) where status == 401:
            clear()
        case (.refresh, false, .unchanged) where status == 401:
            clear()
        case (.establish, true, _), (.refresh, true, _):
            throw NativeServiceError.invalidResponse
        case (_, true, _) where invalidates:
            throw NativeServiceError.invalidResponse
        case (_, _, .unchanged):
            break
        default:
            throw NativeServiceError.invalidResponse
        }

        if request.policy == .bootstrap && success {
            guard cookies != nil, bindingFields.count == 1, let next = bindingFields.first,
                  validHex(next, length: 64), binding == nil || binding == next else {
                throw NativeServiceError.invalidSession
            }
            guard accountFields.count <= 1 else { throw NativeServiceError.invalidSession }
            var nextIdentity: String?
            if let value = accountFields.first {
                guard let uuid = UUID(uuidString: value), uuid.uuidString.lowercased() == value else {
                    throw NativeServiceError.invalidSession
                }
                nextIdentity = value
            }
            guard accountUuid == nil || accountUuid == nextIdentity else { throw NativeServiceError.invalidSession }
            accountUuid = nextIdentity
            binding = next
            if status == 200 { renewRecordingStartLease(now: now) }
            return next
        }
        if sessionProbe && status == 204 {
            renewRecordingStartLease(now: now)
        }
        return nil
    }

    func transportFailed(_ request: NativeRequest) {
        if request.policy == .establish || request.policy == .refresh || RequestPolicy.invalidatesSession(request.path) {
            clear()
        }
    }
}
