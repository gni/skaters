import Foundation
import Darwin

/// In-memory authorization for local private recording startup only.
internal struct RecordingStartLease {
    private static let maximumAgeMilliseconds: Double = 5 * 60 * 1000
    private let binding: String
    private let accountUuid: String
    private let issuedAt: UInt64
    private let millisecondsPerTick: Double

    init(binding: String, accountUuid: String) throws {
        guard validHex(binding, length: 64) else { throw NativeServiceError.invalidSession }
        var timebase = mach_timebase_info_data_t()
        guard mach_timebase_info(&timebase) == KERN_SUCCESS,
              timebase.numer > 0, timebase.denom > 0 else {
            throw NativeServiceError.serviceUnavailable
        }
        self.binding = binding
        self.accountUuid = try canonicalRideUuid(accountUuid)
        self.millisecondsPerTick = Double(timebase.numer) / Double(timebase.denom) / 1000000
        self.issuedAt = mach_continuous_time()
    }

    func permits(binding: String, verifiedAccountUuid: String?) -> Bool {
        guard self.binding == binding, accountUuid == verifiedAccountUuid else { return false }
        let now = mach_continuous_time()
        guard now >= issuedAt else { return false }
        let elapsed = Double(now - issuedAt) * millisecondsPerTick
        return elapsed.isFinite && elapsed >= 0 && elapsed < Self.maximumAgeMilliseconds
    }
}
