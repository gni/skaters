import Foundation

internal final class RideDatabase {
    private typealias Value = RideSQLite.Value
    private let database: RideSQLite
    private let lock = NSLock()

    private struct Header {
        let rideId: String
        let startedAt: Int64
        let stoppedAt: Int64?
        let stopReason: RideStopReason?
        let updatedAt: Int64
        let title: String
        let revision: Int64
        let frozenPayload: String?
    }

    private final class TrackCache {
        let rideId: String
        var revision: Int64
        var points: [RidePoint]
        var distance: Double

        init(rideId: String, revision: Int64, points: [RidePoint], distance: Double) {
            self.rideId = rideId
            self.revision = revision
            self.points = points
            self.distance = distance
        }
    }

    private var activeTrack: TrackCache?

    private init(database: RideSQLite) { self.database = database }

    /// Called once by the process-owned recording runtime.
    static func open(bundle: Bundle = .main) throws -> RideDatabase {
        let repository = RideDatabase(database: try RideSQLite.open(bundle: bundle))
        try repository.recoverInterrupted()
        return repository
    }

    private func locked<T>(_ operation: () throws -> T) throws -> T {
        guard !Thread.isMainThread else { throw RideStorageError.unavailable }
        lock.lock()
        defer { lock.unlock() }
        return try operation()
    }

    private func nextRevision(_ revision: Int64) throws -> Int64 {
        guard revision >= 0, revision < 9007199254740991 else { throw RideStorageError.invalidDraft }
        return revision + 1
    }

    private func scope(_ owner: RideOwner) -> [Value] {
        [.text(owner.credentialScope), .text(owner.accountUuid)]
    }

    private func match(_ owner: RideOwner, _ rideId: String, _ revision: Int64) -> [Value] {
        [.text(rideId), .text(owner.credentialScope), .text(owner.accountUuid), .integer(revision)]
    }

    private func recoverInterrupted() throws {
        try locked {
            let now = try rideNowMilliseconds()
            try database.transaction {
                let changed = try database.execute("""
                    UPDATE ride_drafts SET state = 'stopped', stop_reason = 'process_interrupted',
                    stopped_at = COALESCE((SELECT MAX(recorded_at) FROM ride_points WHERE ride_id = ride_drafts.ride_id), started_at),
                    updated_at = MAX(updated_at, ?, COALESCE((SELECT MAX(recorded_at) FROM ride_points WHERE ride_id = ride_drafts.ride_id), started_at)),
                    revision = revision + 1 WHERE state = 'recording'
                    """, [.integer(now)])
                guard changed <= 1 else { throw RideStorageError.invalidDraft }
            }
        }
    }

    private func header(_ owner: RideOwner, rideId: String? = nil) throws -> Header? {
        let predicate = rideId == nil
            ? " ORDER BY (state = 'recording') DESC, started_at DESC, ride_id LIMIT 1"
            : " AND ride_id = ? LIMIT 2"
        let arguments = scope(owner) + (rideId.map { [Value.text($0)] } ?? [])
        let rows = try database.query("""
            SELECT ride_id, started_at, stopped_at, stop_reason, updated_at, title, revision, frozen_payload
            FROM ride_drafts WHERE credential_scope = ? AND owner_account_uuid = ?\(predicate)
            """, arguments) { row -> Header in
            let rideId = try canonicalRideUuid(row.text(0))
            let startedAt = try row.integer(1)
            let stoppedAt: Int64? = row.isNull(2) ? nil : try row.integer(2)
            var reason: RideStopReason?
            if !row.isNull(3) {
                guard let parsed = RideStopReason(rawValue: try row.text(3)) else { throw RideStorageError.invalidDraft }
                reason = parsed
            }
            let updatedAt = try row.integer(4)
            let title = try database.cipher.open(rideId, "title", row.text(5))
            let revision = try row.integer(6)
            let frozen: String? = row.isNull(7) ? nil : try database.cipher.open(rideId, "frozen", row.text(7))
            try RideUpload.validateTitle(title)
            guard startedAt > 0, updatedAt >= startedAt, revision >= 0, revision <= 9007199254740991,
                  (stoppedAt == nil) == (reason == nil),
                  stoppedAt.map({ $0 >= startedAt && $0 <= updatedAt }) ?? true,
                  frozen == nil || stoppedAt != nil else { throw RideStorageError.invalidDraft }
            return Header(rideId: rideId, startedAt: startedAt, stoppedAt: stoppedAt, stopReason: reason,
                          updatedAt: updatedAt, title: title, revision: revision, frozenPayload: frozen)
        }
        guard rows.count <= 1 else { throw RideStorageError.invalidDraft }
        return rows.first
    }

    private func points(_ header: Header) throws -> [RidePoint] {
        let rows = try database.query("""
            SELECT sequence, encrypted_point, recorded_at FROM ride_points
            WHERE ride_id = ? ORDER BY sequence LIMIT \(RideTrackValidation.maximumPoints + 1)
            """, [.text(header.rideId)]) { row -> (Int64, RidePoint) in
            let point = try database.cipher.openPoint(header.rideId, row.integer(0), row.integer(2), row.text(1))
            guard point.isValid else { throw RideStorageError.invalidDraft }
            return (try row.integer(0), point)
        }
        guard rows.count <= RideTrackValidation.maximumPoints else { throw RideStorageError.invalidDraft }
        var result: [RidePoint] = []
        for (sequence, point) in rows {
            guard sequence == Int64(result.count), point.recordedAt >= header.startedAt,
                  point.recordedAt > (result.last?.recordedAt ?? 0),
                  header.stoppedAt.map({ point.recordedAt <= $0 }) ?? true else {
                throw RideStorageError.invalidDraft
            }
            result.append(point)
        }
        return result
    }

    private func snapshot(_ header: Header) throws -> RideDraft {
        RideDraft(rideId: header.rideId, startedAt: header.startedAt, stoppedAt: header.stoppedAt,
                  stopReason: header.stopReason, updatedAt: header.updatedAt, title: header.title,
                  revision: header.revision, points: try points(header), uploadFrozen: header.frozenPayload != nil)
    }

    /// Compare the account-scoped draft header before reading GPS samples.
    func loadIfChanged(owner: RideOwner, rideId: String, revision: Int64) throws -> (unchanged: Bool, draft: RideDraft?) {
        try locked {
            try database.transaction {
                guard let current = try header(owner) else { return (false, nil) }
                if current.rideId == rideId && current.revision == revision {
                    return (true, nil)
                }
                return (false, try snapshot(current))
            }
        }
    }

    struct DraftSummary {
        let rideId: String
        let startedAt: Int64
        let stoppedAt: Int64?
        let revision: Int64
        let title: String
        let uploadFrozen: Bool
        let pointCount: Int64
    }

    struct Inventory {
        let drafts: [DraftSummary]
        let canStart: Bool
    }

    /// Retrieve bounded account metadata, never GPS coordinates or upload bodies.
    func inventory(owner: RideOwner) throws -> Inventory {
        try locked {
            try database.transaction {
                let drafts = try database.query("""
                    SELECT d.ride_id, d.started_at, d.stopped_at, d.revision, d.title,
                           d.frozen_payload IS NOT NULL,
                           (SELECT COUNT(*) FROM ride_points p WHERE p.ride_id = d.ride_id)
                    FROM ride_drafts d
                    WHERE d.credential_scope = ? AND d.owner_account_uuid = ?
                    ORDER BY (d.state = 'recording') DESC, d.started_at DESC, d.ride_id
                    LIMIT 11
                    """, scope(owner)) { row -> DraftSummary in
                    let rideId = try canonicalRideUuid(row.text(0))
                    let startedAt = try row.integer(1)
                    let stoppedAt = row.isNull(2) ? nil : try row.integer(2)
                    let revision = try row.integer(3)
                    let title = try database.cipher.open(rideId, "title", row.text(4))
                    let uploadFrozen = try row.integer(5) == 1
                    let pointCount = try row.integer(6)
                    try RideUpload.validateTitle(title)
                    guard startedAt > 0, (0...9007199254740991).contains(revision),
                          stoppedAt.map({ $0 >= startedAt }) ?? true,
                          (0...Int64(RideTrackValidation.maximumPoints)).contains(pointCount),
                          !uploadFrozen || (stoppedAt.map({ $0 > startedAt }) == true && pointCount >= 2),
                          stoppedAt != nil || pointCount < Int64(RideTrackValidation.maximumPoints) else {
                        throw RideStorageError.invalidDraft
                    }
                    return DraftSummary(rideId: rideId, startedAt: startedAt, stoppedAt: stoppedAt,
                                        revision: revision, title: title, uploadFrozen: uploadFrozen,
                                        pointCount: pointCount)
                }
                guard drafts.count <= 10 else { throw RideStorageError.invalidDraft }
                let active = try database.query("SELECT 1 FROM ride_drafts WHERE state = 'recording' LIMIT 1") { try $0.integer(0) }
                let versions = try database.query("PRAGMA user_version") { try $0.integer(0) }
                let canStart: Bool
                switch versions {
                case [1]:
                    canStart = active.isEmpty && drafts.isEmpty
                case [2], [3]:
                    let counts = try database.query("SELECT COUNT(*) FROM ride_drafts") { try $0.integer(0) }
                    guard counts.count == 1, let count = counts.first else { throw RideStorageError.invalidDraft }
                    canStart = active.isEmpty && drafts.count < 10 && count < 100
                default:
                    throw RideStorageError.unsupportedSchema
                }
                return Inventory(drafts: drafts, canStart: canStart)
            }
        }
    }

    func load(owner: RideOwner, rideId: String? = nil) throws -> RideDraft? {
        try locked {
            if let rideId = rideId { _ = try canonicalRideUuid(rideId) }
            return try database.transaction {
                guard let current = try header(owner, rideId: rideId) else { return nil }
                return try snapshot(current)
            }
        }
    }

    func start(owner: RideOwner) throws -> RideDraft {
        try locked {
            let draft = try database.transaction {
                // The schema enforces installation-wide recording exclusivity and draft quotas.
                let now = try rideNowMilliseconds()
                let rideId = UUID().uuidString.lowercased()
                let changed = try database.execute("""
                    INSERT INTO ride_drafts (ride_id, credential_scope, owner_account_uuid, state, started_at, updated_at, title)
                    VALUES (?, ?, ?, 'recording', ?, ?, ?)
                    """, [.text(rideId)] + scope(owner) + [.integer(now), .integer(now), .text(database.cipher.seal(rideId, "title", ""))])
                guard changed == 1, let current = try header(owner, rideId: rideId) else { throw RideStorageError.conflict }
                return try snapshot(current)
            }
            activeTrack = TrackCache(rideId: draft.rideId, revision: draft.revision, points: [], distance: 0)
            return draft
        }
    }

    private func cache(for header: Header) throws -> TrackCache {
        if let current = activeTrack, current.rideId == header.rideId, current.revision == header.revision {
            return current
        }
        let path = try points(header)
        var distance = 0.0
        for (left, right) in zip(path, path.dropFirst()) {
            distance += RideTrackValidation.distance(left, right)
        }
        return TrackCache(rideId: header.rideId, revision: header.revision, points: path, distance: distance)
    }

    /// Only a native location worker may supply a GPS sample.
    func append(owner: RideOwner, rideId: String, point: RidePoint) throws -> AppendRideResult {
        try locked {
            _ = try canonicalRideUuid(rideId)
            var committedCache: TrackCache?
            var committedSegment = 0.0
            let result: AppendRideResult = try database.transaction {
                guard let current = try header(owner, rideId: rideId), current.rideId == rideId, current.stoppedAt == nil else {
                    throw RideStorageError.conflict
                }
                let now = try rideNowMilliseconds()
                guard now >= current.startedAt else { throw RideStorageError.invalidDraft }
                guard point.isValid, point.recordedAt >= current.startedAt, point.recordedAt <= now,
                      now - point.recordedAt < 15000 else { return .rejectedSample }
                let track = try cache(for: current)
                guard track.points.count < RideTrackValidation.maximumPoints else { throw RideStorageError.invalidDraft }
                guard let segment = RideTrackValidation.acceptedSegment(path: track.points, point: point,
                                                                        recordedDistance: track.distance) else {
                    return .rejectedSample
                }
                let inserted = try database.execute("""
                    INSERT INTO ride_points (ride_id, sequence, encrypted_point, recorded_at)
                    VALUES (?, ?, ?, ?)
                    """, [.text(rideId), .integer(Int64(track.points.count)),
                          .text(database.cipher.sealPoint(rideId, Int64(track.points.count), point)), .integer(point.recordedAt)])
                guard inserted == 1 else { throw RideStorageError.conflict }
                let revision = try nextRevision(current.revision)
                let limit = track.points.count + 1 == RideTrackValidation.maximumPoints
                var arguments: [Value] = [.integer(max(current.updatedAt, now)), .integer(revision)]
                let changes: String
                if limit {
                    changes = "updated_at = ?, revision = ?, state = 'stopped', stopped_at = ?, stop_reason = 'point_limit'"
                    arguments.append(.integer(point.recordedAt))
                } else {
                    changes = "updated_at = ?, revision = ?"
                }
                let updated = try database.execute("UPDATE ride_drafts SET \(changes) WHERE ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ? AND state = 'recording'",
                                                   arguments + match(owner, rideId, current.revision))
                guard updated == 1 else { throw RideStorageError.conflict }
                committedCache = track
                committedSegment = segment
                return limit ? .pointLimit : .accepted
            }
            // Never mutate the in-memory track before the transaction commits.
            switch result {
            case .pointLimit: activeTrack = nil
            case .accepted:
                guard let track = committedCache else { throw RideStorageError.unavailable }
                track.points.append(point)
                track.distance += committedSegment
                track.revision += 1
                activeTrack = track
            case .rejectedSample: break
            }
            return result
        }
    }

    func stop(owner: RideOwner, rideId: String, reason: RideStopReason) throws -> RideDraft {
        try locked {
            _ = try canonicalRideUuid(rideId)
            let draft = try database.transaction {
                guard let current = try header(owner, rideId: rideId), current.rideId == rideId else { throw RideStorageError.conflict }
                if current.stoppedAt != nil { return try snapshot(current) }
                let endedAt = try points(current).last?.recordedAt ?? current.startedAt
                let updatedAt = max(current.updatedAt, endedAt, try rideNowMilliseconds())
                let revision = try nextRevision(current.revision)
                let changed = try database.execute("""
                    UPDATE ride_drafts SET state = 'stopped', stopped_at = ?, stop_reason = ?, updated_at = ?, revision = ?
                    WHERE ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ? AND state = 'recording'
                    """, [.integer(endedAt), .text(reason.rawValue), .integer(updatedAt), .integer(revision)] + match(owner, rideId, current.revision))
                guard changed == 1, let next = try header(owner, rideId: rideId) else { throw RideStorageError.conflict }
                return try snapshot(next)
            }
            if activeTrack?.rideId == rideId { activeTrack = nil }
            return draft
        }
    }

    func freezeUpload(owner: RideOwner, rideId: String, revision: Int64, title: String) throws -> FrozenRideUpload {
        try locked {
            _ = try canonicalRideUuid(rideId)
            try RideUpload.validateTitle(title)
            return try database.transaction {
                guard let current = try header(owner, rideId: rideId), current.rideId == rideId,
                      current.revision == revision, current.stoppedAt != nil else { throw RideStorageError.conflict }
                if let payload = current.frozenPayload {
                    guard current.title.utf8.elementsEqual(title.utf8), payload.utf8.count <= 512 * 1024,
                          let object = try JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any],
                          object["client_ride_id"] as? String == rideId else { throw RideStorageError.invalidDraft }
                    return FrozenRideUpload(rideId: rideId, revision: revision, body: payload)
                }
                let payload = try RideUpload.encode(snapshot(current), title: title)
                let next = try nextRevision(revision)
                let updated = max(current.updatedAt, try rideNowMilliseconds())
                let changed = try database.execute("""
                    UPDATE ride_drafts SET title = ?, frozen_payload = ?, revision = ?, updated_at = ?
                    WHERE ride_id = ? AND credential_scope = ? AND owner_account_uuid = ? AND revision = ?
                    AND state = 'stopped' AND frozen_payload IS NULL
                    """, [.text(database.cipher.seal(rideId, "title", title)), .text(database.cipher.seal(rideId, "frozen", payload)), .integer(next), .integer(updated)] + match(owner, rideId, revision))
                guard changed == 1 else { throw RideStorageError.conflict }
                return FrozenRideUpload(rideId: rideId, revision: next, body: payload)
            }
        }
    }

    private func deleteStopped(owner: RideOwner, rideId: String, revision: Int64) throws {
        let changed = try database.execute("""
            DELETE FROM ride_drafts WHERE ride_id = ? AND credential_scope = ? AND owner_account_uuid = ?
            AND revision = ? AND state = 'stopped'
            """, match(owner, rideId, revision))
        guard changed == 1 else { throw RideStorageError.conflict }
    }

    /// Call only after native verification of confirmed server persistence.
    func acknowledgeUpload(owner: RideOwner, upload: FrozenRideUpload) throws {
        try locked {
            try database.transaction {
                guard let current = try header(owner, rideId: upload.rideId), current.rideId == upload.rideId,
                      current.revision == upload.revision, current.stoppedAt != nil,
                      let frozen = current.frozenPayload, frozen.utf8.elementsEqual(upload.body.utf8) else {
                    throw RideStorageError.conflict
                }
                try deleteStopped(owner: owner, rideId: upload.rideId, revision: upload.revision)
            }
        }
    }

    /// Called only after confirmed server account deletion, using native-owned identity.
    func eraseAccountDrafts(owner: RideOwner) throws {
        try locked {
            try database.transaction {
                _ = try database.execute("""
                    DELETE FROM ride_drafts WHERE credential_scope = ? AND owner_account_uuid = ?
                    """, [.text(owner.credentialScope), .text(owner.accountUuid)])
            }
        }
    }

    /// Explicit confirmed discard, never automatic after an upload error.
    func discard(owner: RideOwner, rideId: String, revision: Int64) throws {
        try locked {
            _ = try canonicalRideUuid(rideId)
            try database.transaction { try deleteStopped(owner: owner, rideId: rideId, revision: revision) }
        }
    }
}
