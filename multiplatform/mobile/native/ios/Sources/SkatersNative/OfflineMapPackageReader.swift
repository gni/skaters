import Foundation
import CryptoKit
import SQLite3

internal enum OfflineMapError: Error {
    case unavailable
    case invalidPackage
    case integrityFailure
}

/// Must be constructed by the trusted native catalog parser, never from JS metadata.
internal struct OfflineMapPackageIdentity: Sendable {
    let id: String
    let version: Int
    let sizeBytes: Int64
    let sha256: String
    let minZoom: Int
    let maxZoom: Int

    init(id: String, version: Int, sizeBytes: Int64, sha256: String, minZoom: Int, maxZoom: Int) throws {
        func alphanumeric(_ value: UInt8) -> Bool {
            (48...57).contains(value) || (97...122).contains(value)
        }
        let reserved = ["con", "prn", "aux", "nul"].contains(id) ||
            (1...9).contains { id == "com\($0)" || id == "lpt\($0)" }
        guard !reserved else { throw OfflineMapError.invalidPackage }
        let identifier = Array(id.utf8)
        guard (1...64).contains(identifier.count), let first = identifier.first, let last = identifier.last,
              alphanumeric(first), alphanumeric(last), identifier.allSatisfy({ alphanumeric($0) || $0 == 45 }),
              (1...Int(Int32.max)).contains(version), (4096...268435456).contains(sizeBytes),
              sha256.utf8.count == 64, sha256.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              (0...19).contains(minZoom), (minZoom...19).contains(maxZoom) else {
            throw OfflineMapError.invalidPackage
        }
        self.id = id
        self.version = version
        self.sizeBytes = sizeBytes
        self.sha256 = sha256
        self.minZoom = minZoom
        self.maxZoom = maxZoom
    }
}

internal struct OfflinePark: Sendable {
    let id: Int
    let name: String
    let latitude: Double
    let longitude: Double
    let countryCode: String?
}

/// Read-only PNG MBTiles subset. No generic filesystem or SQLite bridge.
internal final class OfflineMapPackageReader {
    private let database: OpaquePointer
    private let identity: OfflineMapPackageIdentity
    private let lock = NSLock()

    private init(database: OpaquePointer, identity: OfflineMapPackageIdentity) {
        self.database = database
        self.identity = identity
    }

    deinit { sqlite3_close_v2(database) }

    private static func hex<D: Sequence>(_ bytes: D) -> String where D.Element == UInt8 {
        bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// The installer must exclude the parent directory from backups before writing files.
    static func installedFile(config: NativeConfig, identity: OfflineMapPackageIdentity) throws -> URL {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: false).resolvingSymlinksInPath()
        let scope = hex(SHA256.hash(data: Data(config.canonicalOrigin.utf8)))
        let file = support.appendingPathComponent("OfflineMaps", isDirectory: true)
            .appendingPathComponent(scope, isDirectory: true)
            .appendingPathComponent(identity.id, isDirectory: true)
            .appendingPathComponent("\(identity.version).mbtiles")
        guard file.standardizedFileURL.path == file.resolvingSymlinksInPath().standardizedFileURL.path else {
            throw OfflineMapError.invalidPackage
        }
        return file
    }

    private static func requireStandaloneFile(_ url: URL, identity: OfflineMapPackageIdentity) throws {
        let files = FileManager.default
        let attributes = try files.attributesOfItem(atPath: url.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular,
              (attributes[.size] as? NSNumber)?.int64Value == identity.sizeBytes,
              ["-journal", "-wal", "-shm"].allSatisfy({ !files.fileExists(atPath: url.path + $0) }) else {
            throw OfflineMapError.invalidPackage
        }
    }

    private static func verifyFile(_ url: URL, identity: OfflineMapPackageIdentity) throws {
        try requireStandaloneFile(url, identity: identity)
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var header = Data()
        while header.count < 100 {
            guard let part = try file.read(upToCount: 100 - header.count), !part.isEmpty else {
                throw OfflineMapError.invalidPackage
            }
            header.append(part)
        }
        let bytes = Array(header)
        guard Data(bytes.prefix(16)) == Data("SQLite format 3\u{0}".utf8), bytes[18] == 1, bytes[19] == 1 else {
            throw OfflineMapError.invalidPackage
        }
        var digest = SHA256()
        digest.update(data: header)
        var total = Int64(header.count)
        while let chunk = try file.read(upToCount: 64 * 1024), !chunk.isEmpty {
            total += Int64(chunk.count)
            guard total <= identity.sizeBytes else { throw OfflineMapError.integrityFailure }
            digest.update(data: chunk)
        }
        guard total == identity.sizeBytes, hex(digest.finalize()) == identity.sha256 else {
            throw OfflineMapError.integrityFailure
        }
        try requireStandaloneFile(url, identity: identity)
    }

    static func open(config: NativeConfig, identity: OfflineMapPackageIdentity) throws -> OfflineMapPackageReader {
        try openVerifiedFile(installedFile(config: config, identity: identity), identity: identity)
    }

    /// Only the native package manager may supply an exclusive staging file.
    static func validateStaged(_ url: URL, identity: OfflineMapPackageIdentity, bounds: [Double]) throws {
        guard bounds.count == 4 else { throw OfflineMapError.invalidPackage }
        let reader = try openVerifiedFile(url, identity: identity)
        _ = try reader.parks(west: bounds[0], south: bounds[1], east: bounds[2], north: bounds[3])
    }

    private static func openVerifiedFile(_ url: URL, identity: OfflineMapPackageIdentity) throws -> OfflineMapPackageReader {
        guard !Thread.isMainThread, url.isFileURL else { throw OfflineMapError.unavailable }
        guard url.standardizedFileURL.path == url.resolvingSymlinksInPath().standardizedFileURL.path else {
            throw OfflineMapError.invalidPackage
        }
        try verifyFile(url, identity: identity)
        var pointer: OpaquePointer?
        let status = sqlite3_open_v2(url.path, &pointer, SQLITE_OPEN_READONLY | SQLITE_OPEN_FULLMUTEX, nil)
        guard status == SQLITE_OK, let database = pointer else {
            if let pointer = pointer { sqlite3_close_v2(pointer) }
            throw OfflineMapError.invalidPackage
        }
        let reader = OfflineMapPackageReader(database: database, identity: identity)
        guard sqlite3_db_readonly(database, "main") == 1 else { throw OfflineMapError.invalidPackage }
        try reader.validateSchema()
        return reader
    }

    private func statement<T>(_ sql: String, operation: (OpaquePointer) throws -> T) throws -> T {
        var pointer: OpaquePointer?
        let status = sqlite3_prepare_v2(database, sql, -1, &pointer, nil)
        guard status == SQLITE_OK, let statement = pointer else {
            if let pointer = pointer { sqlite3_finalize(pointer) }
            throw OfflineMapError.invalidPackage
        }
        defer { sqlite3_finalize(statement) }
        return try operation(statement)
    }

    private func text(_ statement: OpaquePointer, index: Int32, maximumBytes: Int = 128) throws -> String {
        guard sqlite3_column_type(statement, index) == SQLITE_TEXT,
              let bytes = sqlite3_column_text(statement, index) else { throw OfflineMapError.invalidPackage }
        let length = Int(sqlite3_column_bytes(statement, index))
        guard length <= maximumBytes,
              let value = String(bytes: UnsafeBufferPointer(start: bytes, count: length), encoding: .utf8),
              !value.utf8.contains(0) else { throw OfflineMapError.invalidPackage }
        return value
    }

    private func validateSchema() throws {
        try statement("SELECT 1 FROM sqlite_master WHERE type IN ('view', 'trigger') OR (type = 'table' AND upper(ltrim(sql)) LIKE 'CREATE VIRTUAL TABLE%') LIMIT 1") { query in
            guard sqlite3_step(query) == SQLITE_DONE else { throw OfflineMapError.invalidPackage }
        }
        // Both table names are fixed native constants.
        for name in ["metadata", "tiles"] {
            try statement("SELECT type, substr(sql,1,32) FROM sqlite_master WHERE name = '\(name)' LIMIT 2") { query in
                guard sqlite3_step(query) == SQLITE_ROW,
                      try text(query, index: 0) == "table",
                      try text(query, index: 1).trimmingCharacters(in: .whitespacesAndNewlines).uppercased().hasPrefix("CREATE TABLE"),
                      sqlite3_step(query) == SQLITE_DONE else { throw OfflineMapError.invalidPackage }
            }
        }
        try statement("SELECT CASE WHEN typeof(value) = 'text' AND value = 'png' COLLATE BINARY THEN 'png' ELSE NULL END FROM metadata WHERE name = 'format' COLLATE BINARY LIMIT 2") { query in
            guard sqlite3_step(query) == SQLITE_ROW, try text(query, index: 0) == "png",
                  sqlite3_step(query) == SQLITE_DONE else { throw OfflineMapError.invalidPackage }
        }
        let indexQuery = """
            SELECT EXISTS(
                SELECT 1 FROM pragma_index_list('tiles') AS i
                WHERE i.[unique] = 1 AND i.partial = 0
                  AND (SELECT count(*) FROM pragma_index_info(i.name)) = 3
                  AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 0 AND name = 'zoom_level')
                  AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 1 AND name = 'tile_column')
                  AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 2 AND name = 'tile_row')
            )
            """
        try statement(indexQuery) { query in
            guard sqlite3_step(query) == SQLITE_ROW, sqlite3_column_int(query, 0) == 1,
                  sqlite3_step(query) == SQLITE_DONE else { throw OfflineMapError.invalidPackage }
        }
    }

    /// Nil means a legacy tile-only package, not an invalid dataset.
    func parks(west: Double, south: Double, east: Double, north: Double) throws -> [OfflinePark]? {
        guard !Thread.isMainThread else { throw OfflineMapError.unavailable }
        lock.lock()
        defer { lock.unlock() }
        let present = try statement("SELECT name, type, substr(sql,1,32) FROM sqlite_master WHERE name = 'skaters_parks_v1' COLLATE NOCASE LIMIT 2") { query -> Bool in
            let result = sqlite3_step(query)
            if result == SQLITE_DONE { return false }
            guard result == SQLITE_ROW,
                  try text(query, index: 0) == "skaters_parks_v1",
                  try text(query, index: 1) == "table",
                  try text(query, index: 2).trimmingCharacters(in: .whitespacesAndNewlines).uppercased().hasPrefix("CREATE TABLE"),
                  sqlite3_step(query) == SQLITE_DONE else { throw OfflineMapError.invalidPackage }
            return true
        }
        guard present else { return nil }
        let sql = "SELECT CASE WHEN typeof(id) = 'integer' THEN id END, CASE WHEN typeof(name) = 'text' AND length(CAST(name AS BLOB)) BETWEEN 1 AND 1024 THEN name END, CASE WHEN typeof(latitude) IN ('integer','real') THEN latitude END, CASE WHEN typeof(longitude) IN ('integer','real') THEN longitude END, CASE WHEN country_code IS NULL THEN NULL WHEN typeof(country_code) = 'text' AND length(CAST(country_code AS BLOB)) BETWEEN 2 AND 8 THEN country_code ELSE '' END, CASE WHEN typeof(status) = 'text' AND status = 'verified' COLLATE BINARY THEN 'verified' END FROM skaters_parks_v1 LIMIT 2001"
        return try statement(sql) { query in
            var parks: [OfflinePark] = []
            var ids = Set<Int>()
            while true {
                let result = sqlite3_step(query)
                if result == SQLITE_DONE { return parks.sorted { $0.id < $1.id } }
                guard result == SQLITE_ROW, parks.count < 2000,
                      sqlite3_column_type(query, 0) == SQLITE_INTEGER,
                      [SQLITE_INTEGER, SQLITE_FLOAT].contains(sqlite3_column_type(query, 2)),
                      [SQLITE_INTEGER, SQLITE_FLOAT].contains(sqlite3_column_type(query, 3)) else { throw OfflineMapError.invalidPackage }
                let id = sqlite3_column_int64(query, 0)
                let name = try text(query, index: 1, maximumBytes: 1024)
                let latitude = sqlite3_column_double(query, 2)
                let longitude = sqlite3_column_double(query, 3)
                let countryCode = sqlite3_column_type(query, 4) == SQLITE_NULL ? nil : try text(query, index: 4, maximumBytes: 8)
                guard (1...Int64(Int32.max)).contains(id), ids.insert(Int(id)).inserted,
                      (1...256).contains(name.utf16.count), name.trimmingCharacters(in: .whitespacesAndNewlines) == name,
                      !name.unicodeScalars.contains(where: { $0.value <= 31 || (127...159).contains($0.value) }),
                      latitude.isFinite, (south...north).contains(latitude), longitude.isFinite, (west...east).contains(longitude),
                      countryCode.map({ $0.utf8.count == 2 && $0.utf8.allSatisfy({ (65...90).contains($0) }) }) ?? true,
                      try text(query, index: 5) == "verified" else { throw OfflineMapError.invalidPackage }
                parks.append(OfflinePark(id: Int(id), name: name, latitude: latitude, longitude: longitude, countryCode: countryCode))
            }
        }
    }

    /// Nil denotes a missing tile; malformed tiles are not accepted as cache misses.
    func tile(z: Int, x: Int, y: Int) throws -> Data? {
        guard !Thread.isMainThread else { throw OfflineMapError.unavailable }
        let row = try MapTileFormat.tmsRow(z: z, x: x, y: y)
        guard (identity.minZoom...identity.maxZoom).contains(z) else { return nil }
        lock.lock()
        defer { lock.unlock() }
        let sql = "SELECT CASE WHEN typeof(tile_data) = 'blob' AND length(tile_data) BETWEEN 33 AND \(MapTileFormat.maximumBytes) THEN tile_data ELSE NULL END FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 2"
        return try statement(sql) { query in
            guard sqlite3_bind_int(query, 1, Int32(z)) == SQLITE_OK,
                  sqlite3_bind_int(query, 2, Int32(x)) == SQLITE_OK,
                  sqlite3_bind_int(query, 3, Int32(row)) == SQLITE_OK else { throw OfflineMapError.invalidPackage }
            let status = sqlite3_step(query)
            if status == SQLITE_DONE { return nil }
            guard status == SQLITE_ROW, sqlite3_column_type(query, 0) == SQLITE_BLOB,
                  let pointer = sqlite3_column_blob(query, 0) else { throw OfflineMapError.invalidPackage }
            let count = Int(sqlite3_column_bytes(query, 0))
            guard (33...MapTileFormat.maximumBytes).contains(count) else { throw OfflineMapError.invalidPackage }
            let bytes = Data(bytes: pointer, count: count)
            guard sqlite3_step(query) == SQLITE_DONE else { throw OfflineMapError.invalidPackage }
            try MapTileFormat.requireValidPng(bytes)
            return bytes
        }
    }
}
