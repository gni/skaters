import Foundation

internal enum RideStorageError: Error {
    case unavailable
    case invalidDraft
    case conflict
    case unsupportedSchema
}

internal func canonicalRideUuid(_ value: String) throws -> String {
    guard value.utf8.count == 36, let uuid = UUID(uuidString: value),
          uuid.uuidString.lowercased() == value else {
        throw RideStorageError.invalidDraft
    }
    return value
}

internal struct RideOwner {
    let credentialScope: String
    let accountUuid: String

    init(credentialScope: String, accountUuid: String) throws {
        guard (1...512).contains(credentialScope.utf8.count),
              credentialScope.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw RideStorageError.invalidDraft
        }
        self.credentialScope = credentialScope
        self.accountUuid = try canonicalRideUuid(accountUuid)
    }
}

internal enum RideStopReason: String, Sendable {
    case user
    case pointLimit = "point_limit"
    case durationLimit = "duration_limit"
    case permissionLost = "permission_lost"
    case locationUnavailable = "location_unavailable"
    case storageFailure = "storage_failure"
    case processInterrupted = "process_interrupted"
    case sessionChanged = "session_changed"
    case clockChanged = "clock_changed"
}

internal struct RideDraft {
    let rideId: String
    let startedAt: Int64
    let stoppedAt: Int64?
    let stopReason: RideStopReason?
    let updatedAt: Int64
    let title: String
    let revision: Int64
    let points: [RidePoint]
    let uploadFrozen: Bool

    var isRecording: Bool { stoppedAt == nil }
    var canUpload: Bool {
        guard let stoppedAt = stoppedAt else { return false }
        return stoppedAt > startedAt && points.count >= 2
    }
}

internal enum AppendRideResult {
    case accepted, rejectedSample, pointLimit
}

internal func rideNowMilliseconds() throws -> Int64 {
    let value = Date().timeIntervalSince1970 * 1000
    guard value.isFinite, value > 0, value < 253402300800000 else {
        throw RideStorageError.unavailable
    }
    return Int64(value)
}
