import Foundation

/// Shared between the recording worker and main-thread Core Location driver.
internal final class RideLocationTicket: @unchecked Sendable {
    let rideId: String
    private let lock = NSLock()
    private let startup = DispatchSemaphore(value: 0)
    private var valid = true
    private var ready = false

    init(rideId: String) { self.rideId = rideId }

    var isValid: Bool {
        lock.lock()
        defer { lock.unlock() }
        return valid
    }

    func acknowledge() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard valid, !ready else { return false }
        ready = true
        startup.signal()
        return true
    }

    func invalidate() {
        lock.lock()
        defer { lock.unlock() }
        guard valid else { return }
        valid = false
        startup.signal()
    }

    /// Never wait on the main thread or while holding the recording runtime lock.
    func awaitStarted() -> Bool {
        guard !Thread.isMainThread, startup.wait(timeout: .now() + 10) == .success else {
            return false
        }
        lock.lock()
        defer { lock.unlock() }
        return valid && ready
    }
}
