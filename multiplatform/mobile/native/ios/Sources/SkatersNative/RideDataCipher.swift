import Foundation
import CryptoKit
import Security

/// Independent, device-only encryption key for private recording fields.
internal final class RideDataCipher {
    private static let maximumBytes = 524288
    private let key: SymmetricKey

    private init(key: SymmetricKey) { self.key = key }

    static func open(allowCreate: Bool) throws -> RideDataCipher {
        let identity: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.skaters.private-rides.encryption.v1",
            kSecAttrAccount as String: "aes256",
            kSecAttrSynchronizable as String: false
        ]
        var query = identity
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess {
            guard let bytes = result as? Data, bytes.count == 32 else { throw RideStorageError.unavailable }
            return RideDataCipher(key: SymmetricKey(data: bytes))
        }
        guard status == errSecItemNotFound, allowCreate else { throw RideStorageError.unavailable }
        let generated = SymmetricKey(size: .bits256)
        var item = identity
        item[kSecValueData as String] = generated.withUnsafeBytes { Data($0) }
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw RideStorageError.unavailable }
        return try open(allowCreate: false)
    }

    private func aad(_ rideId: String, _ field: String) -> Data {
        Data("skaters-private-ride-v1:\(rideId):\(field)".utf8)
    }

    func seal(_ rideId: String, _ field: String, _ value: String) throws -> String {
        let plain = Data(value.utf8)
        guard plain.count <= Self.maximumBytes, !plain.contains(0) else { throw RideStorageError.invalidDraft }
        let box = try AES.GCM.seal(plain, using: key, authenticating: aad(rideId, field))
        guard let combined = box.combined else { throw RideStorageError.unavailable }
        return "r1." + combined.base64EncodedString()
    }

    func open(_ rideId: String, _ field: String, _ token: String) throws -> String {
        guard token.hasPrefix("r1."), token.utf8.count <= 700000 else { throw RideStorageError.invalidDraft }
        let encoded = String(token.dropFirst(3))
        guard let bytes = Data(base64Encoded: encoded), (28...Self.maximumBytes + 28).contains(bytes.count),
              bytes.base64EncodedString() == encoded else { throw RideStorageError.invalidDraft }
        let box = try AES.GCM.SealedBox(combined: bytes)
        let plain = try AES.GCM.open(box, using: key, authenticating: aad(rideId, field))
        guard let value = String(data: plain, encoding: .utf8), !plain.contains(0) else { throw RideStorageError.invalidDraft }
        return value
    }

    func sealPoint(_ rideId: String, _ sequence: Int64, _ point: RidePoint) throws -> String {
        guard point.isValid else { throw RideStorageError.invalidDraft }
        let data = try JSONSerialization.data(withJSONObject: [point.latitude, point.longitude, point.accuracy])
        guard let value = String(data: data, encoding: .utf8) else { throw RideStorageError.invalidDraft }
        return try seal(rideId, "point:\(sequence):\(point.recordedAt)", value)
    }

    func openPoint(_ rideId: String, _ sequence: Int64, _ recordedAt: Int64, _ token: String) throws -> RidePoint {
        let plain = try open(rideId, "point:\(sequence):\(recordedAt)", token)
        guard let values = try JSONSerialization.jsonObject(with: Data(plain.utf8)) as? [Double], values.count == 3 else {
            throw RideStorageError.invalidDraft
        }
        let point = RidePoint(latitude: values[0], longitude: values[1], accuracy: values[2], recordedAt: recordedAt)
        guard point.isValid else { throw RideStorageError.invalidDraft }
        return point
    }
}
