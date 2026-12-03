import Foundation

/// Process-owned private recording subsystem. All database work runs off main.
internal final class RecordingRuntime: @unchecked Sendable {
    private let lock = NSLock()
    private let sampleWorker = DispatchQueue(label: "com.skaters.private-gps", qos: .utility)
    private let sampleCapacity = DispatchSemaphore(value: 4)
    private var database: RideDatabase?
    private var recorder: RideRecorder?
    private var activeTicket: RideLocationTicket?
    private var activeOwner: RideOwner?
    private var blocked = false

    private func locked<T>(_ operation: () throws -> T) throws -> T {
        guard !Thread.isMainThread else { throw RideStorageError.unavailable }
        lock.lock()
        defer { lock.unlock() }
        return try operation()
    }

    private func requireRecorder() throws -> RideRecorder {
        guard !blocked else { throw RideStorageError.unavailable }
        if let recorder = recorder { return recorder }
        do {
            let opened = try RideDatabase.open()
            let controller = try RideRecorder(database: opened)
            database = opened
            recorder = controller
            return controller
        } catch {
            blocked = true
            throw RideStorageError.unavailable
        }
    }

    /// Called only under the runtime lock. Never wait for the main thread here.
    private func clearActive() {
        let previous = activeTicket
        activeTicket = nil
        activeOwner = nil
        if let previous = previous {
            previous.invalidate()
            let rideId = previous.rideId
            DispatchQueue.main.async { RideLocationDriver.shared.stop(rideId: rideId) }
        }
    }

    private func verifyStart() throws {
        guard !Thread.isMainThread else { throw RideStorageError.unavailable }
        let check = RideLocationTicket(rideId: "preflight")
        DispatchQueue.main.async {
            if check.isValid && RideLocationDriver.shared.canStart() {
                _ = check.acknowledge()
            } else {
                check.invalidate()
            }
        }
        let ready = check.awaitStarted()
        check.invalidate()
        guard ready else { throw RideStorageError.unavailable }
    }

    /// Account-bound runtime state only. Never opens the recording database.
    func isRecording(owner: RideOwner) throws -> Bool {
        try locked {
            guard !blocked else { throw RideStorageError.unavailable }
            guard activeTicket != nil else { return false }
            guard let current = activeOwner,
                  current.accountUuid == owner.accountUuid,
                  current.credentialScope == owner.credentialScope else {
                throw RideStorageError.conflict
            }
            return true
        }
    }

    func loadIfChanged(owner: RideOwner, rideId: String, revision: Int64) throws -> (unchanged: Bool, draft: RideDraft?) {
        try locked {
            _ = try requireRecorder()
            guard let database = database else { throw RideStorageError.unavailable }
            return try database.loadIfChanged(owner: owner, rideId: rideId, revision: revision)
        }
    }

    func inventory(owner: RideOwner) throws -> RideDatabase.Inventory {
        try locked {
            _ = try requireRecorder()
            guard let database = database else { throw RideStorageError.unavailable }
            let result = try database.inventory(owner: owner)
            return RideDatabase.Inventory(drafts: result.drafts, canStart: result.canStart && activeTicket == nil)
        }
    }

    func load(owner: RideOwner, rideId: String? = nil) throws -> RideDraft? {
        try locked {
            _ = try requireRecorder()
            guard let database = database else { throw RideStorageError.unavailable }
            return try database.load(owner: owner, rideId: rideId)
        }
    }

    /// Start only through the authenticated session worker after explicit user action.
    func start(owner: RideOwner) throws -> RideDraft {
        try verifyStart()
        let (draft, ticket): (RideDraft, RideLocationTicket) = try locked {
            guard activeTicket == nil else { throw RideStorageError.conflict }
            let draft = try requireRecorder().start(owner: owner)
            let ticket = RideLocationTicket(rideId: draft.rideId)
            activeTicket = ticket
            activeOwner = owner
            return (draft, ticket)
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self, ticket.isValid else { ticket.invalidate(); return }
            RideLocationDriver.shared.start(ticket: ticket, samples: { [weak self] rideId, points in
                guard rideId == ticket.rideId else { return }
                self?.enqueue(ticket: ticket, points: points)
            }, interrupted: { [weak self] rideId, reason in
                self?.scheduleInterruption(rideId: rideId, reason: reason)
            })
        }
        guard ticket.awaitStarted() else {
            ticket.invalidate()
            try interrupt(rideId: draft.rideId, reason: .processInterrupted)
            throw RideStorageError.unavailable
        }
        return draft
    }

    /// Called by the location driver. Never block its main-thread callbacks.
    private func enqueue(ticket: RideLocationTicket, points: [RidePoint]) {
        guard ticket.isValid else { return }
        guard sampleCapacity.wait(timeout: .now()) == .success else {
            // Fail closed rather than buffering unlimited private location data.
            ticket.invalidate()
            let rideId = ticket.rideId
            DispatchQueue.main.async { RideLocationDriver.shared.stop(rideId: rideId) }
            scheduleInterruption(rideId: rideId, reason: .storageFailure)
            return
        }
        sampleWorker.async { [self] in
            defer { sampleCapacity.signal() }
            for point in points {
                if !ticket.isValid { return }
                do {
                    let result = try accept(ticket: ticket, point: point)
                    if case .stopped = result { return }
                } catch { return }
            }
        }
    }

    private func accept(ticket: RideLocationTicket, point: RidePoint) throws -> RecordingSampleResult {
        try locked {
            guard !blocked, activeTicket === ticket, ticket.isValid else { return .stopped }
            do {
                let result = try requireRecorder().acceptSample(rideId: ticket.rideId, point: point)
                if case .stopped = result { clearActive() }
                return result
            } catch {
                clearActive()
                blocked = true
                throw RideStorageError.unavailable
            }
        }
    }

    private func scheduleInterruption(rideId: String, reason: RideStopReason) {
        sampleWorker.async { [weak self] in
            try? self?.interrupt(rideId: rideId, reason: reason)
        }
    }

    private func interrupt(rideId: String, reason: RideStopReason) throws {
        try locked {
            guard activeTicket?.rideId == rideId else { return }
            clearActive()
            do {
                try recorder?.interrupt(rideId: rideId, reason: reason)
            } catch {
                blocked = true
                throw RideStorageError.unavailable
            }
        }
    }

    func stop(owner: RideOwner, rideId: String) throws {
        try locked {
            guard let ticket = activeTicket else { return }
            guard ticket.rideId == rideId, let current = activeOwner,
                  current.accountUuid == owner.accountUuid,
                  current.credentialScope == owner.credentialScope else { throw RideStorageError.conflict }
            clearActive()
            do {
                guard let recorder = recorder else { throw RideStorageError.unavailable }
                _ = try recorder.stop(owner: owner, rideId: rideId)
            } catch {
                blocked = true
                throw RideStorageError.unavailable
            }
        }
    }

    /// Stop the active recording without requiring its identifier from the UI.
    func stopActive(owner: RideOwner) throws {
        try locked {
            guard let ticket = activeTicket else { return }
            guard let current = activeOwner,
                  current.accountUuid == owner.accountUuid,
                  current.credentialScope == owner.credentialScope else {
                throw RideStorageError.conflict
            }
            clearActive()
            do {
                guard let recorder = recorder else { throw RideStorageError.unavailable }
                _ = try recorder.stop(owner: owner, rideId: ticket.rideId)
            } catch {
                blocked = true
                throw RideStorageError.unavailable
            }
        }
    }

    /// Account deletion has already succeeded; the session worker supplies the owner.
    func eraseAccountDrafts(owner: RideOwner) throws {
        try locked {
            guard activeTicket == nil else { throw RideStorageError.conflict }
            _ = try requireRecorder()
            guard let database = database else { throw RideStorageError.unavailable }
            try database.eraseAccountDrafts(owner: owner)
        }
    }

    /// Authentication must remain able to end even if recording storage fails.
    func stopForSessionChange() {
        try? locked {
            clearActive()
            do { try recorder?.stopForSessionChange() }
            catch { blocked = true }
        }
    }

    func freezeUpload(owner: RideOwner, rideId: String, revision: Int64, title: String) throws -> FrozenRideUpload {
        try locked {
            _ = try requireRecorder()
            guard activeTicket?.rideId != rideId, let database = database else { throw RideStorageError.conflict }
            return try database.freezeUpload(owner: owner, rideId: rideId, revision: revision, title: title)
        }
    }

    func acknowledgeUpload(owner: RideOwner, upload: FrozenRideUpload) throws {
        try locked {
            _ = try requireRecorder()
            guard activeTicket?.rideId != upload.rideId, let database = database else { throw RideStorageError.conflict }
            try database.acknowledgeUpload(owner: owner, upload: upload)
        }
    }

    func discard(owner: RideOwner, rideId: String, revision: Int64) throws {
        try locked {
            _ = try requireRecorder()
            guard activeTicket?.rideId != rideId, let database = database else { throw RideStorageError.conflict }
            try database.discard(owner: owner, rideId: rideId, revision: revision)
        }
    }
}
