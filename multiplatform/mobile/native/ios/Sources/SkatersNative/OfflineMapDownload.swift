import Foundation
import CryptoKit

private final class OfflineMapExchange: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let destination: URL
    private let identity: OfflineMapPackageIdentity
    private let output: FileHandle
    private let cancelled: @Sendable () -> Bool
    private let progress: @Sendable (Int64, Int64) -> Void
    private let completed = DispatchSemaphore(value: 0)
    private var acceptedResponse = false
    private var failed = false
    private var received: Int64 = 0
    private var reported: Int64 = 0
    private var digest = SHA256()
    private var result: Result<Void, Error>?

    init(destination: URL, identity: OfflineMapPackageIdentity, output: FileHandle,
         cancelled: @escaping @Sendable () -> Bool,
         progress: @escaping @Sendable (Int64, Int64) -> Void) {
        self.destination = destination
        self.identity = identity
        self.output = output
        self.cancelled = cancelled
        self.progress = progress
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        do {
            guard !failed, !cancelled(), !acceptedResponse,
                  let http = response as? HTTPURLResponse,
                  http.url == destination, http.statusCode == 200,
                  http.expectedContentLength == -1 || http.expectedContentLength == identity.sizeBytes else {
                throw OfflineMapError.invalidPackage
            }
            try ResponseHeaders.requireMediaType("application/octet-stream", from: http)
            if let encoding = http.value(forHTTPHeaderField: "Content-Encoding"), encoding.lowercased() != "identity" {
                throw OfflineMapError.invalidPackage
            }
            acceptedResponse = true
            completionHandler(.allow)
        } catch {
            failed = true
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        do {
            guard acceptedResponse, !failed, !cancelled(),
                  Int64(data.count) <= identity.sizeBytes - received else { throw OfflineMapError.invalidPackage }
            try output.write(contentsOf: data)
            digest.update(data: data)
            received += Int64(data.count)
            if received - reported >= 256 * 1024 || received == identity.sizeBytes {
                reported = received
                progress(received, identity.sizeBytes)
            }
        } catch {
            failed = true
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        failed = true
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        handleChallenge(challenge, completionHandler: completionHandler)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        handleChallenge(challenge, completionHandler: completionHandler)
    }

    private func handleChallenge(_ challenge: URLAuthenticationChallenge,
                                 completionHandler: (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
            completionHandler(.performDefaultHandling, nil)
        } else {
            failed = true
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        if metrics.transactionMetrics.count > 1 { failed = true }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        defer { completed.signal() }
        guard error == nil, !failed, !cancelled(), acceptedResponse, received == identity.sizeBytes else {
            result = .failure(OfflineMapError.unavailable)
            return
        }
        let hash = digest.finalize().map { String(format: "%02x", $0) }.joined()
        guard hash == identity.sha256 else {
            result = .failure(OfflineMapError.integrityFailure)
            return
        }
        result = .success(())
    }

    func wait() throws {
        completed.wait()
        guard let result = result else { throw OfflineMapError.unavailable }
        try result.get()
    }
}

/// One explicit download. The caller owns staging, quota, closure and cleanup.
internal final class OfflineMapDownload: @unchecked Sendable {
    private let config: NativeConfig
    private let lock = NSLock()
    private var started = false
    private var cancelled = false
    private var activeTask: URLSessionDataTask?

    init(config: NativeConfig) { self.config = config }

    private var isCancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return cancelled
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let task = activeTask
        lock.unlock()
        task?.cancel()
    }

    func checkCancelled() throws {
        guard !isCancelled else { throw OfflineMapError.unavailable }
    }

    private func claim() throws {
        lock.lock()
        defer { lock.unlock() }
        guard !started, !cancelled else { throw OfflineMapError.unavailable }
        started = true
    }

    private func attach(_ task: URLSessionDataTask) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !cancelled else { return false }
        activeTask = task
        return true
    }

    private func detach() {
        lock.lock()
        activeTask = nil
        lock.unlock()
    }

    /// Only native catalog entries and an exclusively owned, empty staging file are accepted.
    func download(package: OfflineMapPackage, output: FileHandle, allowMetered: Bool,
                  progress: @escaping @Sendable (Int64, Int64) -> Void) throws {
        guard !Thread.isMainThread else { throw OfflineMapError.unavailable }
        try claim()
        guard try output.offset() == 0, try output.seekToEnd() == 0 else { throw OfflineMapError.invalidPackage }
        let destination = try config.destination(for: package.downloadPath)
        var request = URLRequest(url: destination, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 300)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.allowsExpensiveNetworkAccess = allowMetered
        request.allowsConstrainedNetworkAccess = allowMetered
        request.setValue("application/octet-stream", forHTTPHeaderField: "Accept")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.tlsMinimumSupportedProtocolVersion = .TLSv13
        configuration.httpCookieStorage = nil
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 300
        configuration.timeoutIntervalForResource = 300
        configuration.waitsForConnectivity = false
        configuration.allowsExpensiveNetworkAccess = allowMetered
        configuration.allowsConstrainedNetworkAccess = allowMetered
        configuration.httpMaximumConnectionsPerHost = 1
        let exchange = OfflineMapExchange(destination: destination, identity: package.identity, output: output,
                                          cancelled: { [self] in isCancelled }, progress: progress)
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .utility
        let session = URLSession(configuration: configuration, delegate: exchange, delegateQueue: queue)
        defer { detach(); session.invalidateAndCancel() }
        let task = session.dataTask(with: request)
        guard attach(task) else { throw OfflineMapError.unavailable }
        progress(0, package.identity.sizeBytes)
        task.resume()
        try exchange.wait()
        try checkCancelled()
        try output.synchronize()
        guard try output.offset() == UInt64(package.identity.sizeBytes) else { throw OfflineMapError.integrityFailure }
        try checkCancelled()
    }
}
