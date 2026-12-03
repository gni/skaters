import Foundation
import UIKit

/// Host-owned foreground transport. Never starts GPS or persists credentials.
internal final class LocationSocketManager: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    private static let protocolName = "skaters.location.v1"
    private static let maximumMessageBytes = 1024
    private static let maximumPendingMessages = 32
    private static let minimumSendInterval: TimeInterval = 5
    private static let pollLease: TimeInterval = 15
    private static let maximumOpenAge: TimeInterval = 45

    struct Snapshot {
        let state: String
        let messages: [String]
    }

    private final class Connection: @unchecked Sendable {
        let id: String
        let reservedAt = ProcessInfo.processInfo.systemUptime
        var lastPollAt = ProcessInfo.processInfo.systemUptime
        var watchdog: DispatchSourceTimer?
        var session: URLSession?
        var task: URLSessionWebSocketTask?
        var started = false
        var opened = false
        var broadcasting = false
        var sending = false
        var lastSentAt: TimeInterval?
        var messages: [String] = []

        init(id: String) { self.id = id }
    }

    private let destination: URL
    private let origin: String
    private let lock = NSLock()
    private var foreground = false
    private var destroyed = false
    private var current: Connection?
    private var lifecycleObservers: [NSObjectProtocol] = []

    init(config: NativeConfig) throws {
        guard var components = URLComponents(url: try config.destination(for: "/location/ws"), resolvingAgainstBaseURL: false),
              components.scheme == "https", components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil else {
            throw NativeServiceError.invalidConfiguration
        }
        components.scheme = "wss"
        guard let destination = components.url else { throw NativeServiceError.invalidConfiguration }
        self.destination = destination
        self.origin = config.canonicalOrigin
        super.init()
    }

    private func locked<T>(_ operation: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try operation()
    }

    @MainActor
    func observeApplicationLifecycle() {
        locked {
            guard !destroyed, lifecycleObservers.isEmpty else { return }
            let center = NotificationCenter.default
            lifecycleObservers = [
                center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                    self?.setForeground(true)
                },
                center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
                    self?.setForeground(false)
                },
                center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                    self?.setForeground(false)
                }
            ]
            foreground = UIApplication.shared.applicationState == .active
        }
    }

    func setForeground(_ available: Bool) {
        locked {
            foreground = available && !destroyed
            if !foreground, let connection = current { terminateLocked(connection) }
        }
    }

    func dispose() {
        locked {
            destroyed = true
            foreground = false
            for observer in lifecycleObservers { NotificationCenter.default.removeObserver(observer) }
            lifecycleObservers.removeAll()
            if let connection = current { terminateLocked(connection) }
        }
    }

    private func terminateLocked(_ connection: Connection) {
        if current === connection { current = nil }
        connection.watchdog?.cancel()
        connection.watchdog = nil
        connection.opened = false
        connection.broadcasting = false
        connection.sending = false
        connection.messages.removeAll(keepingCapacity: false)
        let task = connection.task
        let session = connection.session
        connection.task = nil
        connection.session = nil
        task?.cancel()
        session?.invalidateAndCancel()
    }

    private func expired(_ connection: Connection) -> Bool {
        let now = ProcessInfo.processInfo.systemUptime
        return connection.opened ? now - connection.lastPollAt >= Self.pollLease
            : now - connection.reservedAt >= Self.maximumOpenAge
    }

    private func currentConnectionLocked(id: String) -> Connection? {
        guard let connection = current, connection.id == id else { return nil }
        if expired(connection) {
            terminateLocked(connection)
            return nil
        }
        return connection
    }

    private func startWatchdogLocked(_ connection: Connection) {
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + .seconds(1), repeating: .seconds(1), leeway: .milliseconds(100))
        timer.setEventHandler { [weak self, weak connection] in
            guard let self, let connection else { return }
            self.locked {
                if self.current === connection, self.expired(connection) {
                    self.terminateLocked(connection)
                }
            }
        }
        connection.watchdog = timer
        timer.resume()
    }

    /// Reserve before queuing session authentication, so cancellation can win.
    func reserve(id: String) throws {
        guard let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id else {
            throw NativeServiceError.invalidRequest
        }
        try locked {
            if let connection = current, expired(connection) { terminateLocked(connection) }
            guard foreground, !destroyed, current == nil else { throw NativeServiceError.serviceUnavailable }
            let connection = Connection(id: id)
            current = connection
            startWatchdogLocked(connection)
        }
    }

    private func expireOpening(_ connection: Connection, after seconds: TimeInterval) {
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + seconds) { [weak self, weak connection] in
            guard let self, let connection else { return }
            self.locked {
                if self.current === connection, !connection.opened {
                    self.terminateLocked(connection)
                }
            }
        }
    }

    /// Session authentication must run outside this manager's lock.
    func open(id: String, binding: String, sessions: SessionCoordinator) throws {
        guard validHex(binding, length: 64) else { throw NativeServiceError.invalidRequest }
        let connection = try locked {
            guard let connection = currentConnectionLocked(id: id), !connection.started,
                  foreground, !destroyed else { throw NativeServiceError.serviceUnavailable }
            connection.started = true
            return connection
        }
        do {
            try sessions.openLocationConnection(binding: binding, cancel: { [weak self, weak connection] in
                guard let self, let connection else { return }
                self.locked { self.terminateLocked(connection) }
            }, start: { cookie in
                try self.locked {
                    guard self.current === connection, self.foreground, !self.destroyed, !self.expired(connection) else {
                        throw NativeServiceError.serviceUnavailable
                    }
                    let configuration = URLSessionConfiguration.ephemeral
                    configuration.tlsMinimumSupportedProtocolVersion = .TLSv13
                    configuration.httpShouldSetCookies = false
                    configuration.httpCookieAcceptPolicy = .never
                    configuration.httpCookieStorage = nil
                    configuration.urlCredentialStorage = nil
                    configuration.urlCache = nil
                    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
                    configuration.waitsForConnectivity = false
                    configuration.timeoutIntervalForRequest = 15
                    let queue = OperationQueue()
                    queue.maxConcurrentOperationCount = 1
                    queue.qualityOfService = .utility
                    let session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
                    var request = URLRequest(url: self.destination, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
                    request.httpShouldHandleCookies = false
                    request.setValue(self.origin, forHTTPHeaderField: "Origin")
                    request.setValue(cookie, forHTTPHeaderField: "Cookie")
                    request.setValue("\(Self.protocolName), skaters.session.\(binding)", forHTTPHeaderField: "Sec-WebSocket-Protocol")
                    request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
                    let task = session.webSocketTask(with: request)
                    task.maximumMessageSize = Self.maximumMessageBytes
                    connection.session = session
                    connection.task = task
                    task.resume()
                }
            })
            expireOpening(connection, after: 15)
        } catch {
            locked { terminateLocked(connection) }
            throw error
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol negotiated: String?) {
        locked {
            guard let connection = current, connection.task === webSocketTask,
                  connection.session === session, foreground, !destroyed, !expired(connection) else {
                webSocketTask.cancel()
                return
            }
            guard negotiated == Self.protocolName,
                  webSocketTask.currentRequest?.url == destination,
                  let response = webSocketTask.response as? HTTPURLResponse,
                  response.statusCode == 101,
                  response.value(forHTTPHeaderField: "Set-Cookie") == nil else {
                terminateLocked(connection)
                return
            }
            connection.lastPollAt = ProcessInfo.processInfo.systemUptime
            connection.opened = true
            receiveLocked(connection, task: webSocketTask)
        }
    }

    private func receiveLocked(_ connection: Connection, task: URLSessionWebSocketTask) {
        task.receive { [weak self, weak connection] result in
            guard let self, let connection else { return }
            self.locked {
                guard self.current === connection, connection.task === task,
                      connection.opened, self.foreground else { return }
                guard !self.expired(connection), case .success(.string(let message)) = result,
                      !message.isEmpty, message.utf8.count <= Self.maximumMessageBytes,
                      connection.messages.count < Self.maximumPendingMessages else {
                    self.terminateLocked(connection)
                    return
                }
                connection.messages.append(message)
                self.receiveLocked(connection, task: task)
            }
        }
    }

    private func terminateTask(_ task: URLSessionTask) {
        locked {
            if let connection = current, connection.task === task { terminateLocked(connection) }
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        terminateTask(webSocketTask)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        terminateTask(task)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
        terminateTask(task)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
                          ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
        if !trust { terminateTask(task) }
    }

    func poll(id: String) -> Snapshot {
        locked {
            guard let connection = currentConnectionLocked(id: id) else { return Snapshot(state: "closed", messages: []) }
            guard connection.opened else { return Snapshot(state: "connecting", messages: []) }
            connection.lastPollAt = ProcessInfo.processInfo.systemUptime
            let messages = connection.messages
            connection.messages.removeAll(keepingCapacity: true)
            return Snapshot(state: "open", messages: messages)
        }
    }

    func setBroadcasting(id: String, enabled: Bool) -> Bool {
        locked {
            guard let connection = currentConnectionLocked(id: id), connection.opened, foreground else { return false }
            connection.broadcasting = enabled
            return true
        }
    }

    func sendPosition(id: String, latitude: Double, longitude: Double) throws -> Bool {
        guard latitude.isFinite, longitude.isFinite, (-90.0...90.0).contains(latitude),
              (-180.0...180.0).contains(longitude) else { throw NativeServiceError.invalidRequest }
        return try locked {
            guard let connection = currentConnectionLocked(id: id), connection.opened,
                  connection.broadcasting, foreground, !connection.sending,
                  let task = connection.task else { return false }
            let now = ProcessInfo.processInfo.systemUptime
            if let last = connection.lastSentAt, now - last < Self.minimumSendInterval { return false }
            let data = try JSONSerialization.data(withJSONObject: [
                "latitude": (latitude * 1000).rounded() / 1000,
                "longitude": (longitude * 1000).rounded() / 1000
            ])
            guard let payload = String(data: data, encoding: .utf8) else { throw NativeServiceError.invalidRequest }
            connection.sending = true
            connection.lastSentAt = now
            task.send(.string(payload)) { [weak self, weak connection] error in
                guard let self, let connection else { return }
                self.locked {
                    guard self.current === connection else { return }
                    connection.sending = false
                    if error != nil { self.terminateLocked(connection) }
                }
            }
            return true
        }
    }

    func close(id: String) {
        locked {
            if let connection = current, connection.id == id { terminateLocked(connection) }
        }
    }
}
