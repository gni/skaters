import Foundation

/// Owns the session state. The Capacitor host must supply a bounded background queue.
internal final class SessionCoordinator {
    private let client: NativeHTTPClient
    private let store: CredentialStore
    private let session: SessionState
    private let credentialScope: String
    private let stopRecording: () -> Void
    private let eraseAccountDrafts: (RideOwner) throws -> Void
    private let lock = NSLock()
    private var blocked = false
    private var closeLocationConnection: (() -> Void)?

    /// Cancellation must not wait for network I/O or re-enter this coordinator.
    private func closeLocationConnectionLocked() {
        let cancel = closeLocationConnection
        closeLocationConnection = nil
        cancel?()
    }

    private init(config: NativeConfig, store: CredentialStore, restored: SessionCookies?, stopRecording: @escaping () -> Void, eraseAccountDrafts: @escaping (RideOwner) throws -> Void) {
        self.client = NativeHTTPClient(config: config)
        self.store = store
        self.session = SessionState(names: config.names, restored: restored)
        self.credentialScope = "\(config.canonicalOrigin)|\(config.names.access)"
        self.stopRecording = stopRecording
        self.eraseAccountDrafts = eraseAccountDrafts
    }

    static func start(config: NativeConfig, store: CredentialStore, stopRecording: @escaping () -> Void, eraseAccountDrafts: @escaping (RideOwner) throws -> Void) throws -> SessionCoordinator {
        guard !Thread.isMainThread else { throw NativeServiceError.serviceUnavailable }
        let now = try unixNow()
        var restored: SessionCookies?
        if let record = try store.load() {
            do {
                restored = try SessionCookies.restore(record, now: now)
            } catch {
                try store.clear()
                restored = nil
            }
        }
        return SessionCoordinator(config: config, store: store, restored: restored, stopRecording: stopRecording, eraseAccountDrafts: eraseAccountDrafts)
    }

    private func locked<T>(_ operation: () throws -> T) throws -> T {
        guard !Thread.isMainThread else { throw NativeServiceError.serviceUnavailable }
        lock.lock()
        defer { lock.unlock() }
        guard !blocked else { throw NativeServiceError.storageUnavailable }
        return try operation()
    }

    private func clearPersistent() throws {
        do {
            try store.clear()
        } catch {
            session.clear()
            blocked = true
            throw NativeServiceError.storageUnavailable
        }
    }

    private func persistCurrent() throws {
        do {
            if let record = session.refreshRecord(now: try unixNow()) {
                try store.replace(record)
            } else {
                try store.clear()
            }
        } catch {
            session.clear()
            blocked = true
            try? store.clear()
            throw NativeServiceError.storageUnavailable
        }
    }

    /// Requires exclusive host ownership and completion of the previous host's work.
    func prepareForReattachment() throws {
        try locked {
            closeLocationConnectionLocked()
            session.resetBindingForBootstrap()
        }
    }

    /// Authorize and register a native-owned location connection under the session lock.
    func openLocationConnection(binding: String, cancel: @escaping () -> Void,
                                start: (String) throws -> Void) throws {
        try locked {
            let probe = try NativeRequest(method: "GET", path: "/api/users/session",
                                          headers: ["x-skater-session": binding], body: nil)
            try session.validateBinding(probe)
            guard try processLocked(probe).status == 204 else { throw NativeServiceError.invalidSession }
            let cookie = try session.locationAccessCookie(expectedBinding: binding, now: unixNow())
            closeLocationConnectionLocked()
            closeLocationConnection = cancel
            do {
                try start(cookie)
            } catch {
                closeLocationConnectionLocked()
                throw error
            }
        }
    }

    /// The account owner is established only through authenticated native state.
    func withRecordingOwner<T>(binding: String, requireServerConfirmation: Bool,
                               operation: (RideOwner) throws -> T) throws -> T {
        try locked {
            let probe = try NativeRequest(method: "GET", path: "/api/users/session",
                                          headers: ["x-skater-session": binding], body: nil)
            try session.validateBinding(probe)
            if requireServerConfirmation {
                guard try processLocked(probe).status == 204 else { throw NativeServiceError.invalidSession }
            }
            guard let identity = session.verifiedAccountUuid(now: try unixNow()) else {
                throw NativeServiceError.invalidSession
            }
            let owner = try RideOwner(credentialScope: credentialScope, accountUuid: identity)
            return try operation(owner)
        }
    }

    /// Inventory eligibility is advisory; startup independently revalidates authorization.
    func withRecordingInventoryOwner<T>(binding: String,
                                        operation: (RideOwner, Bool) throws -> T) throws -> T {
        try withRecordingOwner(binding: binding, requireServerConfirmation: false) { owner in
            let eligible = session.recordingStartAccountUuid(expectedBinding: binding, now: try unixNow()) == owner.accountUuid
            return try operation(owner, eligible)
        }
    }

    /// Explicit local startup never falls back from a failed server verification.
    func withRecordingStartOwner<T>(binding: String, localOnly: Bool,
                                    operation: (RideOwner) throws -> T) throws -> T {
        if !localOnly {
            return try withRecordingOwner(binding: binding, requireServerConfirmation: true, operation: operation)
        }
        return try locked {
            let probe = try NativeRequest(method: "GET", path: "/api/users/session",
                                          headers: ["x-skater-session": binding], body: nil)
            try session.validateBinding(probe)
            guard let identity = session.recordingStartAccountUuid(expectedBinding: binding, now: try unixNow()) else {
                throw NativeServiceError.invalidSession
            }
            return try operation(RideOwner(credentialScope: credentialScope, accountUuid: identity))
        }
    }

    /// Stop-only authorization. An expired access token must not prevent GPS termination.
    func stopRecordingForBinding(binding: String, operation: (RideOwner) throws -> Void) throws {
        try locked {
            let probe = try NativeRequest(method: "GET", path: "/api/users/session",
                                          headers: ["x-skater-session": binding], body: nil)
            try session.validateBinding(probe)
            guard let identity = session.retainedAccountUuid() else { throw NativeServiceError.invalidSession }
            try operation(RideOwner(credentialScope: credentialScope, accountUuid: identity))
        }
    }

    /// Complete credential processing even if the JavaScript caller disappears.
    func process(_ request: NativeRequest) throws -> NativeResponse {
        try locked { try processLocked(request) }
    }

    /// Used when a recording upload already owns the session lock.
    func uploadRecording(binding: String, prepare: (RideOwner) throws -> FrozenRideUpload,
                         acknowledge: (RideOwner, FrozenRideUpload) throws -> Void) throws -> (Int, Int64?) {
        try locked {
            let probe = try NativeRequest(method: "GET", path: "/api/users/session",
                                          headers: ["x-skater-session": binding], body: nil)
            try session.validateBinding(probe)
            guard try processLocked(probe).status == 204,
                  let identity = session.verifiedAccountUuid(now: try unixNow()) else {
                throw NativeServiceError.invalidSession
            }
            let owner = try RideOwner(credentialScope: credentialScope, accountUuid: identity)
            let upload = try prepare(owner)
            let request = try NativeRequest(method: "POST", path: "/api/rides",
                                            headers: ["x-skater-session": binding, "content-type": "application/json"],
                                            body: upload.body)
            let response = try processLocked(request)
            guard response.status == 201 else { return (response.status, nil) }
            let saved = try RideUpload.verifyResponse(upload, response: response)
            guard session.retainedAccountUuid() == identity else { throw NativeServiceError.invalidSession }
            try acknowledge(owner, upload)
            return (201, saved)
        }
    }

    /// The caller already owns lock. Never call process() recursively from here.
    private func processLocked(_ request: NativeRequest) throws -> NativeResponse {
        guard !blocked else { throw NativeServiceError.storageUnavailable }
        try session.validateBinding(request)
        let previousIdentity = session.retainedAccountUuid()
        let endsRecording = request.policy == .establish || RequestPolicy.invalidatesSession(request.path)
        let changesCredentials = endsRecording || request.policy == .refresh
        let hadCredentials = session.refreshRecord(now: try unixNow()) != nil
        if changesCredentials { closeLocationConnectionLocked() }
        if endsRecording { stopRecording() }
        defer {
            if blocked || (previousIdentity != nil && previousIdentity != session.retainedAccountUuid()) {
                stopRecording()
                closeLocationConnectionLocked()
            }
        }
        if changesCredentials { try clearPersistent() }
        let outcome = Result<NativeResponse, Error> {
            let response = try client.send(request, session: session)
            if request.method == "POST", request.path == "/api/users/me/delete", response.status == 200 {
                do {
                    guard let identity = previousIdentity else { throw NativeServiceError.invalidSession }
                    try eraseAccountDrafts(RideOwner(credentialScope: credentialScope, accountUuid: identity))
                } catch {
                    // Server deletion succeeded. Do not restore credentials on a local cleanup failure.
                    var headers = response.headers
                    headers["x-skaters-local-cleanup-failed"] = "1"
                    return NativeResponse(status: response.status, headers: headers, body: response.body)
                }
            }
            return response
        }
        if changesCredentials {
            switch outcome {
            case .success(let response):
                if response.status >= 500 || (request.policy == .refresh && !(200...299).contains(response.status)) {
                    session.clear()
                }
            case .failure:
                session.clear()
            }
            try persistCurrent()
        } else if hadCredentials {
            let now: Int64
            do { now = try unixNow() }
            catch {
                session.clear()
                try clearPersistent()
                throw error
            }
            if session.refreshRecord(now: now) == nil { try clearPersistent() }
        }
        return try outcome.get()
    }
}
