import Foundation
import CoreFoundation

/// Private upload body. Do not log or expose through IPC.
internal struct FrozenRideUpload {
    let rideId: String
    let revision: Int64
    let body: String
}

internal enum RideUpload {
    static func validateTitle(_ title: String) throws {
        guard title.unicodeScalars.count <= 200, !title.utf8.contains(0) else {
            throw RideStorageError.invalidDraft
        }
    }

    private static func formatter(fractional: Bool) -> ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = fractional ? [.withInternetDateTime, .withFractionalSeconds] : [.withInternetDateTime]
        return formatter
    }

    static func encode(_ draft: RideDraft, title: String) throws -> String {
        guard draft.canUpload, let stoppedAt = draft.stoppedAt,
              draft.points.count <= RideTrackValidation.maximumPoints else {
            throw RideStorageError.invalidDraft
        }
        _ = try canonicalRideUuid(draft.rideId)
        try validateTitle(title)
        let dateFormat = formatter(fractional: true)
        var path: [[Any]] = []
        for point in draft.points {
            guard point.isValid else { throw RideStorageError.invalidDraft }
            path.append([point.latitude, point.longitude, point.recordedAt])
        }
        let payload: [String: Any] = [
            "client_ride_id": draft.rideId,
            "title": title,
            "start_time": dateFormat.string(from: Date(timeIntervalSince1970: Double(draft.startedAt) / 1000)),
            "end_time": dateFormat.string(from: Date(timeIntervalSince1970: Double(stoppedAt) / 1000)),
            "path_data": path
        ]
        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        guard data.count <= 512 * 1024, let body = String(data: data, encoding: .utf8) else {
            throw RideStorageError.invalidDraft
        }
        return body
    }

    private static func object(_ text: String) throws -> [String: Any] {
        guard text.utf8.count <= 4 * 1024 * 1024,
              let object = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
            throw RideStorageError.invalidDraft
        }
        return object
    }

    private static func number(_ value: Any?) throws -> Double {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
              value.doubleValue.isFinite else { throw RideStorageError.invalidDraft }
        return value.doubleValue
    }

    private static func integer(_ value: Any?) throws -> Int64 {
        let number = try number(value)
        guard number >= 0, number <= 9007199254740991,
              number.rounded(.towardZero) == number else { throw RideStorageError.invalidDraft }
        return Int64(number)
    }

    private static func timestamp(_ value: Any?) throws -> Int64 {
        guard let text = value as? String,
              let date = formatter(fractional: true).date(from: text) ?? formatter(fractional: false).date(from: text) else {
            throw RideStorageError.invalidDraft
        }
        let millis = (date.timeIntervalSince1970 * 1000).rounded()
        guard millis.isFinite, millis > 0, millis < 253402300800000 else {
            throw RideStorageError.invalidDraft
        }
        return Int64(millis)
    }

    static func verifyResponse(_ upload: FrozenRideUpload, response: NativeResponse) throws -> Int64 {
        guard response.status == 201, let body = response.body else { throw RideStorageError.conflict }
        let sent = try object(upload.body)
        let saved = try object(body)
        let serverId = try integer(saved["id"])
        // A mutable title is not the identity of an already saved recording.
        // Older servers omit the retry key; retain their exact-title check.
        if let returnedKey = saved["client_ride_id"] {
            guard returnedKey as? String == upload.rideId else { throw RideStorageError.conflict }
        } else {
            guard let sentTitle = sent["title"] as? String, let savedTitle = saved["title"] as? String,
                  sentTitle.utf8.elementsEqual(savedTitle.utf8) else { throw RideStorageError.conflict }
        }
        guard serverId > 0, sent["client_ride_id"] as? String == upload.rideId,
              try timestamp(sent["start_time"]) == timestamp(saved["start_time"]),
              try timestamp(sent["end_time"]) == timestamp(saved["end_time"]),
              let expected = sent["path_data"] as? [[Any]], let actual = saved["path_data"] as? [[Any]],
              (2...RideTrackValidation.maximumPoints).contains(expected.count), expected.count == actual.count else {
            throw RideStorageError.conflict
        }
        for (left, right) in zip(expected, actual) {
            guard left.count == 3, right.count == 3,
                  try number(left[0]) == number(right[0]),
                  try number(left[1]) == number(right[1]),
                  try integer(left[2]) == integer(right[2]) else {
                throw RideStorageError.conflict
            }
        }
        return serverId
    }
}
