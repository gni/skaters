import Foundation
import CryptoKit
import Darwin

/// Access only under the process-owned package manager's state lock.
internal final class OfflineMapStorage {
    private let files = FileManager.default
    private let root: URL
    private let registry: URL
    private var uncertain = false
    private let protection = FileProtectionType.completeUntilFirstUserAuthentication

    init(config: NativeConfig) throws {
        guard !Thread.isMainThread else { throw OfflineMapError.unavailable }
        let support = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                    appropriateFor: nil, create: true).resolvingSymlinksInPath()
        let scope = SHA256.hash(data: Data(config.canonicalOrigin.utf8)).map { String(format: "%02x", $0) }.joined()
        root = support.appendingPathComponent("OfflineMaps", isDirectory: true).appendingPathComponent(scope, isDirectory: true)
        registry = root.appendingPathComponent("installed.json")
        try ensureDirectory(root.deletingLastPathComponent(), excludeBackup: true)
        try ensureDirectory(root, excludeBackup: true)
    }

    func requireAvailable() throws {
        guard !uncertain else { throw OfflineMapError.unavailable }
    }

    private func attributes(_ url: URL) throws -> [FileAttributeKey: Any]? {
        do { return try files.attributesOfItem(atPath: url.path) }
        catch let error as NSError where error.domain == NSCocoaErrorDomain &&
            (error.code == NSFileNoSuchFileError || error.code == NSFileReadNoSuchFileError) { return nil }
    }

    private func syncDirectory(_ url: URL) throws {
        let descriptor = Darwin.open(url.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
        guard descriptor >= 0 else { throw OfflineMapError.unavailable }
        defer { _ = Darwin.close(descriptor) }
        guard Darwin.fsync(descriptor) == 0 else { throw OfflineMapError.unavailable }
    }

    private func protect(_ url: URL, directory: Bool) throws {
        let expected: FileAttributeType = directory ? .typeDirectory : .typeRegular
        guard let info = try attributes(url), info[.type] as? FileAttributeType == expected,
              url.standardizedFileURL.path == url.resolvingSymlinksInPath().standardizedFileURL.path else {
            throw OfflineMapError.invalidPackage
        }
        let mode = directory ? 0o700 : 0o600
        try files.setAttributes([.protectionKey: protection, .posixPermissions: mode], ofItemAtPath: url.path)
        let actual = try files.attributesOfItem(atPath: url.path)
        let raw = (actual[.protectionKey] as? FileProtectionType)?.rawValue ?? (actual[.protectionKey] as? String)
        guard raw == protection.rawValue, (actual[.posixPermissions] as? NSNumber)?.intValue == mode else {
            throw OfflineMapError.unavailable
        }
    }

    private func ensureDirectory(_ url: URL, excludeBackup: Bool = false) throws {
        if try attributes(url) == nil {
            try files.createDirectory(at: url, withIntermediateDirectories: false,
                                      attributes: [.protectionKey: protection, .posixPermissions: 0o700])
            try syncDirectory(url.deletingLastPathComponent())
        }
        try protect(url, directory: true)
        if excludeBackup {
            var directory = url
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
            guard try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true else {
                throw OfflineMapError.unavailable
            }
        }
    }

    private func validRegion(_ name: String) -> Bool {
        let bytes = Array(name.utf8)
        func alphanumeric(_ value: UInt8) -> Bool { (48...57).contains(value) || (97...122).contains(value) }
        guard (1...64).contains(bytes.count), let first = bytes.first, let last = bytes.last else { return false }
        return alphanumeric(first) && alphanumeric(last) && bytes.allSatisfy { alphanumeric($0) || $0 == 45 }
    }

    private func validPackageName(_ name: String) -> Bool {
        guard name.hasSuffix(".mbtiles") else { return false }
        let text = String(name.dropLast(8))
        guard let version = Int32(text), version > 0 else { return false }
        return String(version) == text
    }

    private func validTemporaryName(_ name: String) -> Bool {
        guard name.hasSuffix(".tmp") else { return false }
        for prefix in ["download-", "registry-"] where name.hasPrefix(prefix) {
            let text = String(name.dropFirst(prefix.count).dropLast(4))
            if let uuid = UUID(uuidString: text), uuid.uuidString.lowercased() == text { return true }
        }
        return false
    }

    private func entries(_ directory: URL) throws -> [URL] {
        let entries = try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil, options: [])
        guard entries.count <= 512 else { throw OfflineMapError.invalidPackage }
        return entries
    }

    private struct Inventory {
        var files: [URL] = []
        var directories: [URL] = []
        var bytes: Int64 = 0
    }

    private func inventory() throws -> Inventory {
        var result = Inventory()
        func add(_ url: URL) throws {
            guard let info = try attributes(url), info[.type] as? FileAttributeType == .typeRegular,
                  let size = (info[.size] as? NSNumber)?.int64Value, size >= 0,
                  result.files.count < 512 else { throw OfflineMapError.invalidPackage }
            let (total, overflow) = result.bytes.addingReportingOverflow(size)
            guard !overflow else { throw OfflineMapError.invalidPackage }
            result.bytes = total
            result.files.append(url)
        }
        for entry in try entries(root) {
            let name = entry.lastPathComponent
            let info = try attributes(entry)
            if info?[.type] as? FileAttributeType == .typeDirectory, validRegion(name) {
                result.directories.append(entry)
                for child in try entries(entry) {
                    guard validPackageName(child.lastPathComponent) else { throw OfflineMapError.invalidPackage }
                    try add(child)
                }
            } else if name == "installed.json" || validTemporaryName(name) {
                try add(entry)
            } else { throw OfflineMapError.invalidPackage }
        }
        return result
    }

    private func packageURL(_ identity: OfflineMapPackageIdentity) -> URL {
        root.appendingPathComponent(identity.id, isDirectory: true).appendingPathComponent("\(identity.version).mbtiles")
    }

    private func readRegistry() throws -> Data? {
        guard let info = try attributes(registry) else { return nil }
        guard info[.type] as? FileAttributeType == .typeRegular,
              let size = (info[.size] as? NSNumber)?.intValue,
              (1...OfflineMapCatalog.maximumBytes).contains(size) else { throw OfflineMapError.invalidPackage }
        let input = try FileHandle(forReadingFrom: registry)
        defer { try? input.close() }
        var data = Data()
        while let chunk = try input.read(upToCount: min(8192, OfflineMapCatalog.maximumBytes + 1 - data.count)), !chunk.isEmpty {
            data.append(chunk)
            guard data.count <= OfflineMapCatalog.maximumBytes else { throw OfflineMapError.invalidPackage }
        }
        guard data.count == size else { throw OfflineMapError.invalidPackage }
        return data
    }

    func load() throws -> [OfflineMapPackage] {
        try requireAvailable()
        if let bytes = try readRegistry() { return try OfflineMapCatalog.parseInstalled(bytes).packages }
        guard try inventory().files.allSatisfy({ $0.deletingLastPathComponent().path == root.path }) else {
            throw OfflineMapError.invalidPackage
        }
        try replaceRegistry([])
        return []
    }

    /// Only call while no reader can reference an uncommitted package.
    func cleanAbandoned(_ installed: [OfflineMapPackage]) throws {
        try requireAvailable()
        let retained = Set(installed.map { packageURL($0.identity).path })
        let current = try inventory()
        // Preserve unreferenced versions when the committed inventory is incomplete.
        for entry in installed {
            guard let info = try attributes(packageURL(entry.identity)),
                  info[.type] as? FileAttributeType == .typeRegular,
                  (info[.size] as? NSNumber)?.int64Value == entry.identity.sizeBytes else { return }
        }
        for file in current.files where file.path != registry.path && !retained.contains(file.path) {
            try files.removeItem(at: file)
            try syncDirectory(file.deletingLastPathComponent())
        }
        for directory in current.directories where try entries(directory).isEmpty {
            try files.removeItem(at: directory)
            try syncDirectory(root)
        }
    }

    func reserve(_ sizeBytes: Int64) throws {
        try requireAvailable()
        guard (4096...268435456).contains(sizeBytes) else { throw OfflineMapError.invalidPackage }
        let required = sizeBytes + Int64(OfflineMapCatalog.maximumBytes)
        let disk = try files.attributesOfFileSystem(forPath: root.path)
        guard try inventory().bytes <= OfflineMapCatalog.maximumStorageBytes - required,
              let free = (disk[.systemFreeSize] as? NSNumber)?.int64Value,
              free >= required + 1024 * 1024 else { throw OfflineMapError.unavailable }
    }

    private func createTemporary(_ prefix: String) throws -> (URL, FileHandle) {
        try requireAvailable()
        let url = root.appendingPathComponent("\(prefix)-\(UUID().uuidString.lowercased()).tmp")
        let descriptor = Darwin.open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o600))
        guard descriptor >= 0 else { throw OfflineMapError.unavailable }
        let output = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        do {
            try protect(url, directory: false)
            return (url, output)
        } catch {
            try? output.close()
            try? files.removeItem(at: url)
            throw error
        }
    }

    func createStaging() throws -> (URL, FileHandle) { try createTemporary("download") }

    func discardStaging(_ url: URL) throws {
        try requireAvailable()
        guard url.deletingLastPathComponent().path == root.path,
              validTemporaryName(url.lastPathComponent) else { throw OfflineMapError.invalidPackage }
        if try attributes(url) != nil {
            try files.removeItem(at: url)
            try syncDirectory(root)
        }
    }

    func publish(_ staged: URL, identity: OfflineMapPackageIdentity) throws {
        try requireAvailable()
        guard staged.deletingLastPathComponent().path == root.path,
              validTemporaryName(staged.lastPathComponent) else { throw OfflineMapError.invalidPackage }
        let destination = packageURL(identity)
        try ensureDirectory(destination.deletingLastPathComponent())
        guard try attributes(destination) == nil else { throw OfflineMapError.invalidPackage }
        // Exclusive process ownership prevents a concurrent destination writer.
        guard Darwin.rename(staged.path, destination.path) == 0 else { throw OfflineMapError.unavailable }
        try syncDirectory(destination.deletingLastPathComponent())
        try syncDirectory(root)
    }

    func replaceRegistry(_ packages: [OfflineMapPackage]) throws {
        try requireAvailable()
        let bytes = try OfflineMapCatalog.encodeInstalled(packages)
        let (temporary, output) = try createTemporary("registry")
        var replacing = false
        defer {
            try? output.close()
            if !uncertain { try? discardStaging(temporary) }
        }
        do {
            try output.write(contentsOf: bytes)
            try output.synchronize()
            try output.close()
            replacing = true
            guard Darwin.rename(temporary.path, registry.path) == 0 else { throw OfflineMapError.unavailable }
            try syncDirectory(root)
            guard try readRegistry() == bytes else { throw OfflineMapError.unavailable }
        } catch {
            if replacing { uncertain = true }
            throw error
        }
    }
}
