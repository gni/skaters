import Foundation

internal struct PrivateHTTPResponse {
    let status: Int
    let response: HTTPURLResponse
    let body: Data
}

/// One bounded exchange. Delegate callbacks run on a private serial queue.
/// The caller must be a background worker, never the main thread.
private final class Exchange: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let limit: Int
    private let destination: URL
    private let completed = DispatchSemaphore(value: 0)
    private var response: HTTPURLResponse?
    private var body = Data()
    private var failed = false
    private var result: Result<PrivateHTTPResponse, Error>?

    init(destination: URL, limit: Int) {
        self.destination = destination
        self.limit = limit
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard self.response == nil, let http = response as? HTTPURLResponse,
              http.url == destination, (200...599).contains(http.statusCode),
              !(300...399).contains(http.statusCode),
              http.expectedContentLength <= Int64(limit) else {
            failed = true
            completionHandler(.cancel)
            return
        }
        self.response = http
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard !failed, data.count <= limit - body.count else {
            failed = true
            dataTask.cancel()
            return
        }
        body.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        failed = true
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
            completionHandler(.performDefaultHandling, nil)
        } else {
            failed = true
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    needNewBodyStream completionHandler: @escaping (InputStream?) -> Void) {
        failed = true
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        // Detect unexpected multiple HTTP transactions. This is diagnostic
        // protection, not a guarantee that a server mutation was never replayed.
        if metrics.transactionMetrics.count > 1 { failed = true }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if !failed, error == nil, let response = response {
            result = .success(PrivateHTTPResponse(status: response.statusCode, response: response, body: body))
        } else {
            result = .failure(NativeServiceError.invalidResponse)
        }
        completed.signal()
    }

    func wait() throws -> PrivateHTTPResponse {
        completed.wait()
        guard let result = result else { throw NativeServiceError.invalidResponse }
        return try result.get()
    }
}

internal final class RestrictedHTTPTransport {
    private let timeout: TimeInterval

    init(timeout: TimeInterval) { self.timeout = timeout }

    func execute(_ request: URLRequest, maximumBytes: Int) throws -> PrivateHTTPResponse {
        guard !Thread.isMainThread, let destination = request.url,
              destination.scheme == "https", maximumBytes > 0 else {
            throw NativeServiceError.invalidRequest
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.tlsMinimumSupportedProtocolVersion = .TLSv13
        configuration.httpCookieStorage = nil
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        configuration.waitsForConnectivity = false
        configuration.httpMaximumConnectionsPerHost = 1

        let delegate = Exchange(destination: destination, limit: maximumBytes)
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .utility
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: queue)
        defer { session.finishTasksAndInvalidate() }
        let task = session.dataTask(with: request)
        task.resume()
        return try delegate.wait()
    }
}
