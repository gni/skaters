import Foundation

internal struct RidePoint: Sendable {
    let latitude: Double
    let longitude: Double
    let accuracy: Double
    let recordedAt: Int64

    var isValid: Bool {
        latitude.isFinite && (-90.0...90.0).contains(latitude) &&
        longitude.isFinite && (-180.0...180.0).contains(longitude) &&
        accuracy.isFinite && (0.0...50.0).contains(accuracy) && recordedAt > 0
    }
}

/// Keep aligned with frontend trackValidation.ts and authoritative backend validation.
internal enum RideTrackValidation {
    static let maximumPoints = 5000
    private static let maximumSpeed = 55.0 / 3.6
    private static let gpsNoise = 25.0
    private static let windowMilliseconds: Int64 = 10000
    private static let earthRadius = 6371000.0

    static func distance(_ first: RidePoint, _ second: RidePoint) -> Double {
        let dLat = (second.latitude - first.latitude) * Double.pi / 180
        let dLon = (second.longitude - first.longitude) * Double.pi / 180
        let lat1 = first.latitude * Double.pi / 180
        let lat2 = second.latitude * Double.pi / 180
        let a = sin(dLat / 2) * sin(dLat / 2) + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        let clamped = min(1.0, max(0.0, a))
        return earthRadius * 2 * atan2(sqrt(clamped), sqrt(1 - clamped))
    }

    /// Returns the accepted segment distance, or nil for an invalid sample.
    static func acceptedSegment(path: [RidePoint], point: RidePoint, recordedDistance: Double) -> Double? {
        guard point.isValid, path.count < maximumPoints,
              recordedDistance.isFinite, recordedDistance >= 0 else { return nil }
        guard let last = path.last, let first = path.first else { return 0 }
        let elapsed = point.recordedAt - last.recordedAt
        let segment = distance(last, point)
        guard elapsed > 0, segment.isFinite,
              segment <= gpsNoise + maximumSpeed * Double(elapsed) / 1000 else { return nil }
        let totalElapsed = point.recordedAt - first.recordedAt
        guard recordedDistance + segment <= 2 * gpsNoise + maximumSpeed * Double(totalElapsed) / 1000 else { return nil }

        if elapsed <= windowMilliseconds {
            var anchor = path.count - 1
            var windowDistance = segment
            while anchor > 0 && point.recordedAt - path[anchor - 1].recordedAt <= windowMilliseconds {
                windowDistance += distance(path[anchor - 1], path[anchor])
                anchor -= 1
            }
            let windowElapsed = point.recordedAt - path[anchor].recordedAt
            guard windowDistance <= 2 * gpsNoise + maximumSpeed * Double(windowElapsed) / 1000 else { return nil }
        }
        return segment
    }
}
