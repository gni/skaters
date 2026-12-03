import Foundation
import Security

internal enum NativeServiceError: Error {
    case invalidConfiguration
    case invalidRequest
    case invalidResponse
    case invalidSession
    case storageUnavailable
    case serviceUnavailable
    case restartRequired
}

internal protocol CredentialStore: AnyObject {
    func load() throws -> String?
    func replace(_ record: String) throws
    func clear() throws
}

/// Call exclusively from the native session worker, never from the UI thread.
internal final class KeychainCredentialStore: CredentialStore {
    private let service = "Skaters Native Session v1"
    private let account: String
    private let emptyRecord = Data("empty:v1".utf8)
    private let maximumRecordBytes = 512

    init(origin: String, cookieName: String) throws {
        let scope = "\(origin)|\(cookieName)"
        guard origin.hasPrefix("https://"),
              cookieName.hasPrefix("__Host-"),
              (8...128).contains(cookieName.utf8.count),
              cookieName.utf8.allSatisfy({ (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95 }),
              scope.utf8.count <= 512,
              scope.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw NativeServiceError.invalidConfiguration
        }
        account = scope
    }

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false
        ]
    }

    private func readData() throws -> Data? {
        var attributes = query
        attributes[kSecReturnData as String] = true
        attributes[kSecReturnAttributes as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess,
              let item = result as? [String: Any],
              let data = item[kSecValueData as String] as? Data,
              let accessibility = item[kSecAttrAccessible as String] as? String,
              accessibility == (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String),
              data.count <= maximumRecordBytes else {
            throw NativeServiceError.storageUnavailable
        }
        return data
    }

    func load() throws -> String? {
        guard let data = try readData(), data != emptyRecord else { return nil }
        guard !data.isEmpty, data.allSatisfy({ $0 <= 127 }),
              let record = String(data: data, encoding: .ascii) else {
            throw NativeServiceError.storageUnavailable
        }
        return record
    }

    private func writeData(_ data: Data) throws {
        guard !data.isEmpty, data.count <= maximumRecordBytes else {
            throw NativeServiceError.invalidSession
        }
        let changes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            changes.forEach { item[$0.key] = $0.value }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else {
                throw NativeServiceError.storageUnavailable
            }
        } else if status != errSecSuccess {
            throw NativeServiceError.storageUnavailable
        }
        guard try readData() == data else {
            throw NativeServiceError.storageUnavailable
        }
    }

    func replace(_ record: String) throws {
        guard !record.isEmpty, record != "empty:v1", record.utf8.count <= maximumRecordBytes,
              record.utf8.allSatisfy({ $0 <= 127 }) else {
            throw NativeServiceError.invalidSession
        }
        try writeData(Data(record.utf8))
    }

    func clear() throws {
        // Replace the refresh credential with an explicit invalidation marker.
        try writeData(emptyRecord)
    }

    func verifyAvailable() throws {
        // Preserve an existing credential while verifying the storage policy.
        if let existing = try load() {
            try replace(existing)
        } else {
            try clear()
        }
    }
}
