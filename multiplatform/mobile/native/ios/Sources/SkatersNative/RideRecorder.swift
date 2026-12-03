import Foundation
import Darwin

internal enum RecordingSampleResult {
    case accepted, rejected, stopped
}

/// Private recording controller. OS location callbacks must be dispatched to a worker.
internal final class RideRecorder {
    private struct ActiveRecording {
        let owner: RideOwner
        let rideId: String
        let wallAnchor: Int64
        let monotonicAnchor: Double
    }

    private let database: RideDatabase
    private let lock = NSLock()
    private let timeScale: Double
    private var active: ActiveRecording?
    private var blocked = false

    init(database: RideDatabase) throws {
        var timebase = mach_timebase_info_data_t()
        guard mach_timebase_info(&timebase) == KERN_SUCCESS, timebase.denom > 0, timebase.numer > 0 else {
            throw RideStorageError.unavailable
        }
        self.database = database
        self.timeScale = Double(timebase.numer) / Double(timebase.denom) / 1000000
    }

    private func locked<T>(_ operation: () throws -> T) throws -> T {
        guard !Thread.isMainThread else { throw RideStorageError.unavailable }
        lock.lock()
        defer { lock.unlock() }
        return try operation()
    }

    private func monotonicMilliseconds() -> Double {
        Double(mach_continuous_time()) * timeScale
    }

    func isActive(rideId: String) throws -> Bool {
        try locked { !blocked && active?.rideId == rideId }
    }

    func start(owner: RideOwner) throws -> RideDraft {
        try locked {
            guard !blocked, active == nil else { throw RideStorageError.conflict }
            let wall = try rideNowMilliseconds()
            let monotonic = monotonicMilliseconds()
            let draft = try database.start(owner: owner)
            active = ActiveRecording(owner: owner, rideId: draft.rideId, wallAnchor: wall,
                                     monotonicAnchor: monotonic)
            return draft
        }
    }

    private func clockIsConsistent(_ recording: ActiveRecording) throws -> Bool {
        let elapsed = monotonicMilliseconds() - recording.monotonicAnchor
        let wallElapsed = Double(try rideNowMilliseconds() - recording.wallAnchor)
        return elapsed.isFinite && elapsed >= 0 && wallElapsed >= 0 && abs(wallElapsed - elapsed) <= 15000
    }

    private func finish(_ recording: ActiveRecording, reason: RideStopReason) throws -> RideDraft {
        // Invalidate ownership before terminal storage, even if persistence fails.
        active = nil
        do {
            return try database.stop(owner: recording.owner, rideId: recording.rideId, reason: reason)
        } catch {
            blocked = true
            throw RideStorageError.unavailable
        }
    }

    func acceptSample(rideId: String, point: RidePoint) throws -> RecordingSampleResult {
        try locked {
            guard !blocked, let recording = active else { return .stopped }
            guard recording.rideId == rideId else { return .rejected }
            let consistent = (try? clockIsConsistent(recording)) == true
            if !consistent {
                _ = try finish(recording, reason: .clockChanged)
                return .stopped
            }
            do {
                switch try database.append(owner: recording.owner, rideId: rideId, point: point) {
                case .accepted: return .accepted
                case .rejectedSample: return .rejected
                case .pointLimit:
                    active = nil
                    return .stopped
                }
            } catch {
                active = nil
                blocked = true
                // Preserve all previously committed points. Recovery may be required.
                _ = try? database.stop(owner: recording.owner, rideId: rideId, reason: .storageFailure)
                throw RideStorageError.unavailable
            }
        }
    }

    func stop(owner: RideOwner, rideId: String) throws -> RideDraft {
        try locked {
            guard let recording = active else {
                guard let draft = try database.load(owner: owner, rideId: rideId), draft.rideId == rideId,
                      !draft.isRecording else { throw RideStorageError.conflict }
                return draft
            }
            guard recording.rideId == rideId, recording.owner.accountUuid == owner.accountUuid,
                  recording.owner.credentialScope == owner.credentialScope else { throw RideStorageError.conflict }
            return try finish(recording, reason: .user)
        }
    }

    func stopForSessionChange() throws {
        try locked {
            if let recording = active { _ = try finish(recording, reason: .sessionChanged) }
        }
    }

    func interrupt(rideId: String, reason: RideStopReason) throws {
        try locked {
            if let recording = active, recording.rideId == rideId {
                _ = try finish(recording, reason: reason)
            }
        }
    }
}
