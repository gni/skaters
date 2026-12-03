import Foundation
import SQLite3

/// Native implementation detail. Never expose SQL, file paths or handles through IPC.
/// The owning repository serializes all access to this connection.
internal final class RideSQLite {
    enum Value {
        case text(String), integer(Int64), real(Double), null
    }

    struct Row {
        fileprivate let statement: OpaquePointer

        func isNull(_ index: Int32) -> Bool {
            sqlite3_column_type(statement, index) == SQLITE_NULL
        }

        func integer(_ index: Int32) throws -> Int64 {
            guard sqlite3_column_type(statement, index) == SQLITE_INTEGER else {
                throw RideStorageError.invalidDraft
            }
            return sqlite3_column_int64(statement, index)
        }

        func real(_ index: Int32) throws -> Double {
            let kind = sqlite3_column_type(statement, index)
            guard kind == SQLITE_FLOAT || kind == SQLITE_INTEGER else {
                throw RideStorageError.invalidDraft
            }
            let value = sqlite3_column_double(statement, index)
            guard value.isFinite else { throw RideStorageError.invalidDraft }
            return value
        }

        func text(_ index: Int32) throws -> String {
            guard sqlite3_column_type(statement, index) == SQLITE_TEXT,
                  let bytes = sqlite3_column_text(statement, index) else {
                throw RideStorageError.invalidDraft
            }
            let count = Int(sqlite3_column_bytes(statement, index))
            guard count <= 700000,
                  let value = String(bytes: UnsafeBufferPointer(start: bytes, count: count), encoding: .utf8),
                  !value.utf8.contains(0) else { throw RideStorageError.invalidDraft }
            return value
        }
    }

    private let handle: OpaquePointer
    private var poisoned = false
    private(set) var cipher: RideDataCipher!

    private init(handle: OpaquePointer) { self.handle = handle }

    deinit { sqlite3_close_v2(handle) }

    private static func protect(_ url: URL, directory: Bool) throws {
        let files = FileManager.default
        let attributes = try files.attributesOfItem(atPath: url.path)
        let expected: FileAttributeType = directory ? .typeDirectory : .typeRegular
        guard attributes[.type] as? FileAttributeType == expected else {
            throw RideStorageError.unavailable
        }
        let protection = FileProtectionType.completeUntilFirstUserAuthentication
        try files.setAttributes([
            .protectionKey: protection,
            .posixPermissions: directory ? 0o700 : 0o600
        ], ofItemAtPath: url.path)
        let actual = try files.attributesOfItem(atPath: url.path)[.protectionKey]
        let raw = (actual as? FileProtectionType)?.rawValue ?? (actual as? String)
        guard raw == protection.rawValue else { throw RideStorageError.unavailable }
    }

    static func open(bundle: Bundle = .main) throws -> RideSQLite {
        guard !Thread.isMainThread else { throw RideStorageError.unavailable }
        let files = FileManager.default
        let support = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                    appropriateFor: nil, create: true)
        var directory = support.appendingPathComponent("PrivateRides", isDirectory: true)
        if !files.fileExists(atPath: directory.path) {
            try files.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [
                .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
                .posixPermissions: 0o700
            ])
        }
        try protect(directory, directory: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        guard try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true else {
            throw RideStorageError.unavailable
        }
        let path = directory.appendingPathComponent("rides.sqlite3")
        let sidecars = ["-journal", "-wal", "-shm"].map { URL(fileURLWithPath: path.path + $0) }
        if !files.fileExists(atPath: path.path) {
            // Do not recreate an absent database if recovery files remain.
            guard !sidecars.contains(where: { files.fileExists(atPath: $0.path) }),
                  files.createFile(atPath: path.path, contents: nil, attributes: [
                    .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
                    .posixPermissions: 0o600
                  ]) else { throw RideStorageError.unavailable }
        }
        try protect(path, directory: false)
        for sidecar in sidecars where files.fileExists(atPath: sidecar.path) {
            try protect(sidecar, directory: false)
        }
        var pointer: OpaquePointer?
        let result = sqlite3_open_v2(path.path, &pointer, SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil)
        guard result == SQLITE_OK, let handle = pointer else {
            if let pointer = pointer { sqlite3_close_v2(pointer) }
            throw RideStorageError.unavailable
        }
        let database = RideSQLite(handle: handle)
        guard sqlite3_busy_timeout(handle, 2000) == SQLITE_OK else { throw RideStorageError.unavailable }
        try database.exec("PRAGMA foreign_keys = ON")
        let foreignKeys = try database.query("PRAGMA foreign_keys") { try $0.integer(0) }
        guard foreignKeys == [1] else { throw RideStorageError.unavailable }
        let journal = try database.query("PRAGMA journal_mode = DELETE") { try $0.text(0) }
        guard journal == ["delete"] else { throw RideStorageError.unavailable }
        try database.exec("PRAGMA synchronous = FULL")
        let synchronous = try database.query("PRAGMA synchronous") { try $0.integer(0) }
        guard synchronous == [2] else { throw RideStorageError.unavailable }
        let version = try database.scalar("PRAGMA user_version")
        guard (0...3).contains(version) else { throw RideStorageError.unsupportedSchema }
        database.cipher = try RideDataCipher.open(allowCreate: version < 3)
        try database.exec("PRAGMA secure_delete = ON")
        try database.migrate(bundle: bundle)
        return database
    }

    private func executeResource(bundle: Bundle, name: String, expected: Int) throws {
        guard let url = bundle.url(forResource: name, withExtension: "sql", subdirectory: "skaters/recording") else {
            throw RideStorageError.unsupportedSchema
        }
        let schema = try String(contentsOf: url, encoding: .utf8)
        guard (1...65536).contains(schema.utf8.count) else { throw RideStorageError.unsupportedSchema }
        let statements = schema.replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: "\n-- statement\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard statements.count == expected, statements.allSatisfy({ !$0.isEmpty }) else {
            throw RideStorageError.unsupportedSchema
        }
        for statement in statements { try exec(statement) }
    }

    private func validateColumns(encrypted: Bool = false) throws {
        let drafts = try query("PRAGMA table_info(ride_drafts)") { try $0.text(1) }
        let points = try query("PRAGMA table_info(ride_points)") { try $0.text(1) }
        guard drafts == ["ride_id", "credential_scope", "owner_account_uuid", "state", "started_at",
                         "stopped_at", "stop_reason", "updated_at", "title", "frozen_payload", "revision"],
              points == (encrypted ? ["ride_id", "sequence", "encrypted_point", "recorded_at"] : ["ride_id", "sequence", "latitude", "longitude", "accuracy", "recorded_at"]) else {
            throw RideStorageError.unsupportedSchema
        }
    }

    private func scalar(_ sql: String) throws -> Int64 {
        let rows = try query(sql) { try $0.integer(0) }
        guard rows.count == 1, let value = rows.first else { throw RideStorageError.invalidDraft }
        return value
    }

    private func validateReferences() throws {
        guard try scalar("PRAGMA foreign_keys") == 1 else { throw RideStorageError.unavailable }
        let references = try query("PRAGMA foreign_key_list(ride_points)") { row in
            try [row.text(2), row.text(3), row.text(4), row.text(6)]
        }
        guard references == [["ride_drafts", "ride_id", "ride_id", "CASCADE"]] else {
            throw RideStorageError.unsupportedSchema
        }
        let violations = try query("PRAGMA foreign_key_check") { _ in true }
        guard violations.isEmpty else { throw RideStorageError.invalidDraft }
    }

    private func migrate(bundle: Bundle) throws {
        try transaction {
            let version = try scalar("PRAGMA user_version")
            guard (0...3).contains(version) else { throw RideStorageError.unsupportedSchema }
            if version == 0 {
                let existing = try query("SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' LIMIT 1") { try $0.text(0) }
                guard existing.isEmpty else { throw RideStorageError.unsupportedSchema }
                try executeResource(bundle: bundle, name: "schema-v1", expected: 6)
            }
            try validateColumns(encrypted: version == 3)
            if version < 2 {
                try validateReferences()
                guard try scalar("SELECT COUNT(*) FROM (SELECT 1 FROM ride_drafts GROUP BY credential_scope, owner_account_uuid HAVING COUNT(*) > 1)") == 0 else {
                    throw RideStorageError.invalidDraft
                }
                let draftCount = try scalar("SELECT COUNT(*) FROM ride_drafts")
                let pointCount = try scalar("SELECT COUNT(*) FROM ride_points")
                try executeResource(bundle: bundle, name: "migrate-v1-v2", expected: 14)
                try validateColumns()
                guard try scalar("SELECT COUNT(*) FROM ride_drafts") == draftCount,
                      try scalar("SELECT COUNT(*) FROM ride_points") == pointCount else {
                    throw RideStorageError.invalidDraft
                }
            }
            if version < 3 { try migrateEncryption(bundle: bundle) }
            try validateColumns(encrypted: true)
            try validateReferences()
            guard try scalar("SELECT COUNT(*) FROM ride_drafts WHERE state = 'recording'") <= 1 else {
                throw RideStorageError.invalidDraft
            }
            guard try scalar("SELECT COUNT(*) FROM (SELECT 1 FROM ride_drafts GROUP BY credential_scope, owner_account_uuid HAVING COUNT(*) > 10)") == 0 else {
                throw RideStorageError.invalidDraft
            }
            let objects = try scalar("SELECT COUNT(*) FROM sqlite_master WHERE (type = 'index' AND name IN ('one_active_ride', 'ride_drafts_by_owner')) OR (type = 'trigger' AND name IN ('validate_ride_point_insert', 'immutable_ride_point', 'validate_ride_update', 'enforce_ride_draft_capacity'))")
            guard objects == 6 else { throw RideStorageError.unsupportedSchema }
            try exec("PRAGMA user_version = 3")
        }
    }

    private func migrateEncryption(bundle: Bundle) throws {
        let draftCount = try scalar("SELECT COUNT(*) FROM ride_drafts")
        let pointCount = try scalar("SELECT COUNT(*) FROM ride_points")
        guard draftCount <= 100, pointCount <= 500000 else { throw RideStorageError.invalidDraft }
        try executeResource(bundle: bundle, name: "migrate-v2-v3-prepare", expected: 2)
        let ids = try query("SELECT ride_id FROM ride_drafts ORDER BY ride_id") { try canonicalRideUuid($0.text(0)) }
        for id in ids {
            let records = try query("SELECT title, frozen_payload FROM ride_drafts WHERE ride_id = ?", [.text(id)]) { row -> (String, String?) in
                (try row.text(0), row.isNull(1) ? nil : try row.text(1))
            }
            guard records.count == 1, let record = records.first else { throw RideStorageError.invalidDraft }
            let title = try cipher.seal(id, "title", record.0)
            let frozen: Value = try record.1.map { .text(try cipher.seal(id, "frozen", $0)) } ?? .null
            guard try execute("INSERT INTO ride_drafts_v3 (ride_id, credential_scope, owner_account_uuid, state, started_at, stopped_at, stop_reason, updated_at, title, frozen_payload, revision) SELECT ride_id, credential_scope, owner_account_uuid, state, started_at, stopped_at, stop_reason, updated_at, ?, ?, revision FROM ride_drafts WHERE ride_id = ?", [.text(title), frozen, .text(id)]) == 1 else { throw RideStorageError.conflict }
            let points = try query("SELECT sequence, latitude, longitude, accuracy, recorded_at FROM ride_points WHERE ride_id = ? ORDER BY sequence", [.text(id)]) { row -> (Int64, RidePoint) in
                (try row.integer(0), RidePoint(latitude: try row.real(1), longitude: try row.real(2), accuracy: try row.real(3), recordedAt: try row.integer(4)))
            }
            for (sequence, point) in points {
                let sealed = try cipher.sealPoint(id, sequence, point)
                guard try execute("INSERT INTO ride_points_v3 (ride_id, sequence, encrypted_point, recorded_at) VALUES (?, ?, ?, ?)", [.text(id), .integer(sequence), .text(sealed), .integer(point.recordedAt)]) == 1 else { throw RideStorageError.conflict }
            }
        }
        try executeResource(bundle: bundle, name: "migrate-v2-v3-finish", expected: 10)
        guard try scalar("SELECT COUNT(*) FROM ride_drafts") == draftCount,
              try scalar("SELECT COUNT(*) FROM ride_points") == pointCount else { throw RideStorageError.invalidDraft }
    }

    private func exec(_ sql: String) throws {
        guard !poisoned, sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK else {
            throw RideStorageError.unavailable
        }
    }

    func transaction<T>(_ operation: () throws -> T) throws -> T {
        try exec("BEGIN IMMEDIATE")
        do {
            let result = try operation()
            try exec("COMMIT")
            return result
        } catch {
            if sqlite3_exec(handle, "ROLLBACK", nil, nil, nil) != SQLITE_OK { poisoned = true }
            throw error
        }
    }

    private func prepare(_ sql: String, _ arguments: [Value]) throws -> OpaquePointer {
        guard !poisoned else { throw RideStorageError.unavailable }
        var pointer: OpaquePointer?
        guard sqlite3_prepare_v2(handle, sql, -1, &pointer, nil) == SQLITE_OK,
              let statement = pointer else {
            if let pointer = pointer { sqlite3_finalize(pointer) }
            throw RideStorageError.unavailable
        }
        do {
            guard sqlite3_bind_parameter_count(statement) == Int32(arguments.count) else {
                throw RideStorageError.invalidDraft
            }
            for (offset, value) in arguments.enumerated() {
                let index = Int32(offset + 1)
                let result: Int32
                switch value {
                case .text(let text):
                    guard text.utf8.count <= 700000, !text.utf8.contains(0) else { throw RideStorageError.invalidDraft }
                    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
                    result = text.withCString { sqlite3_bind_text(statement, index, $0, -1, transient) }
                case .null: result = sqlite3_bind_null(statement, index)
                case .integer(let number): result = sqlite3_bind_int64(statement, index, number)
                case .real(let number):
                    guard number.isFinite else { throw RideStorageError.invalidDraft }
                    result = sqlite3_bind_double(statement, index, number)
                }
                guard result == SQLITE_OK else { throw RideStorageError.unavailable }
            }
            return statement
        } catch {
            sqlite3_finalize(statement)
            throw error
        }
    }

    func execute(_ sql: String, _ arguments: [Value] = []) throws -> Int {
        let statement = try prepare(sql, arguments)
        defer { sqlite3_finalize(statement) }
        guard sqlite3_step(statement) == SQLITE_DONE else { throw RideStorageError.unavailable }
        return Int(sqlite3_changes(handle))
    }

    func query<T>(_ sql: String, _ arguments: [Value] = [], decode: (Row) throws -> T) throws -> [T] {
        let statement = try prepare(sql, arguments)
        defer { sqlite3_finalize(statement) }
        var rows: [T] = []
        while true {
            let result = sqlite3_step(statement)
            if result == SQLITE_DONE { return rows }
            guard result == SQLITE_ROW, rows.count < 5000 else { throw RideStorageError.unavailable }
            rows.append(try decode(Row(statement: statement)))
        }
    }
}
