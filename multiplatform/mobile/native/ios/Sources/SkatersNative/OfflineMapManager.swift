import Foundation

internal struct OfflineMapProgress: Sendable {
    let transferId: String
    let regionId: String
    let version: Int
    let receivedBytes: Int64
    let totalBytes: Int64
    let publishing: Bool
}

/// One process-owned manager, independent of the WebView lifecycle.
internal final class OfflineMapManager: @unchecked Sendable {
    private let config: NativeConfig
    private let maps: NativeMapClient
    private let mutation = NSLock()
    private let stateLock = NSLock()
    private let activeLock = NSLock()
    private var storage: OfflineMapStorage?
    private var installed: [OfflineMapPackage]?
    private var readers: [String: OfflineMapPackageReader] = [:]
    private var readerOrder: [String] = []
    private var active: Transfer?

    private final class Transfer: @unchecked Sendable {
        let id = UUID().uuidString.lowercased()
        let entry: OfflineMapPackage
        let download: OfflineMapDownload
        private let lock = NSLock()
        private var received: Int64 = 0
        private var publishing = false

        init(entry: OfflineMapPackage, config: NativeConfig) {
            self.entry = entry
            self.download = OfflineMapDownload(config: config)
        }

        func update(_ bytes: Int64) {
            lock.lock()
            defer { lock.unlock() }
            received = bytes
        }

        func cancel() -> Bool {
            lock.lock()
            defer { lock.unlock() }
            guard !publishing else { return false }
            download.cancel()
            return true
        }

        func beginPublication() throws {
            lock.lock()
            defer { lock.unlock() }
            try download.checkCancelled()
            publishing = true
        }

        func snapshot() -> OfflineMapProgress {
            lock.lock()
            defer { lock.unlock() }
            return OfflineMapProgress(transferId: id, regionId: entry.identity.id,
                                      version: entry.identity.version, receivedBytes: received,
                                      totalBytes: entry.identity.sizeBytes, publishing: publishing)
        }
    }

    init(config: NativeConfig, maps: NativeMapClient) {
        self.config = config
        self.maps = maps
    }

    private func requireWorker() throws {
        guard !Thread.isMainThread else { throw OfflineMapError.unavailable }
    }

    private func withState<T>(_ operation: () throws -> T) rethrows -> T {
        stateLock.lock()
        defer { stateLock.unlock() }
        return try operation()
    }

    private func storageLocked() throws -> OfflineMapStorage {
        if let existing = storage { return existing }
        let created = try OfflineMapStorage(config: config)
        storage = created
        return created
    }

    private func loadLocked() throws -> [OfflineMapPackage] {
        let storage = try storageLocked()
        try storage.requireAvailable()
        if let installed = installed { return installed }
        let packages = try storage.load()
        // Registry inspection must not depend on successful abandoned-file cleanup.
        // Cleanup remains part of explicit package mutations.
        installed = packages
        return packages
    }

    private func closeReaderLocked(_ id: String) {
        readers.removeValue(forKey: id)
        readerOrder.removeAll { $0 == id }
    }

    private func activeTransfer() -> Transfer? {
        activeLock.lock()
        defer { activeLock.unlock() }
        return active
    }

    private func setActive(_ transfer: Transfer?) {
        activeLock.lock()
        defer { activeLock.unlock() }
        active = transfer
    }

    func installedPackages() throws -> [OfflineMapPackage] {
        try requireWorker()
        return try withState { try loadLocked() }
    }

    func progress() -> OfflineMapProgress? { activeTransfer()?.snapshot() }

    func cancel(transferId: String) -> Bool {
        guard let transfer = activeTransfer(), transfer.id == transferId else { return false }
        return transfer.cancel()
    }

    private func sameIdentity(_ first: OfflineMapPackageIdentity, _ second: OfflineMapPackageIdentity) -> Bool {
        first.id == second.id && first.version == second.version && first.sizeBytes == second.sizeBytes &&
        first.sha256 == second.sha256 && first.minZoom == second.minZoom && first.maxZoom == second.maxZoom
    }

    /// Expected metadata only constrains the independently validated native catalog.
    func install(id: String, version: Int, expectedSha256: String, expectedSizeBytes: Int64, allowMetered: Bool) throws -> OfflineMapPackage {
        try requireWorker()
        guard mutation.try() else { throw OfflineMapError.unavailable }
        var staged: URL?
        defer {
            withState {
                if let staged = staged, let storage = storage { try? storage.discardStaging(staged) }
            }
            setActive(nil)
            mutation.unlock()
        }
        guard let entry = try maps.offlineCatalog().find(id: id, version: version) else {
            throw OfflineMapError.unavailable
        }
        guard entry.identity.sha256 == expectedSha256, entry.identity.sizeBytes == expectedSizeBytes else {
            throw OfflineMapError.integrityFailure
        }
        let previous = try withState { () throws -> OfflineMapPackage? in
            let packages = try loadLocked()
            try storageLocked().cleanAbandoned(packages)
            return packages.first { $0.identity.id == id }
        }
        if let previous = previous {
            guard version >= previous.identity.version else { throw OfflineMapError.invalidPackage }
            if version == previous.identity.version {
                guard sameIdentity(entry.identity, previous.identity), entry.bounds == previous.bounds else { throw OfflineMapError.integrityFailure }
                try withState { _ = try OfflineMapPackageReader.open(config: config, identity: previous.identity) }
                return previous
            }
        }
        let transfer = Transfer(entry: entry, config: config)
        let (file, output) = try withState { () throws -> (URL, FileHandle) in
            let packages = try loadLocked()
            guard previous != nil || packages.count < 128 else { throw OfflineMapError.unavailable }
            let storage = try storageLocked()
            try storage.reserve(entry.identity.sizeBytes)
            let staging = try storage.createStaging()
            staged = staging.0
            setActive(transfer)
            return staging
        }
        defer { try? output.close() }
        try transfer.download.download(package: entry, output: output, allowMetered: allowMetered) { received, _ in transfer.update(received) }
        try output.close()
        try transfer.download.checkCancelled()
        try OfflineMapPackageReader.validateStaged(file, identity: entry.identity, bounds: entry.bounds)
        transfer.update(entry.identity.sizeBytes)
        try withState {
            let current = try loadLocked()
            let replacement = (current.filter { $0.identity.id != id } + [entry]).sorted { $0.identity.id < $1.identity.id }
            _ = try OfflineMapCatalog.encodeInstalled(replacement)
            let storage = try storageLocked()
            try transfer.beginPublication()
            closeReaderLocked(id)
            try storage.publish(file, identity: entry.identity)
            try storage.replaceRegistry(replacement)
            installed = replacement
            // Commit succeeded. Cleanup errors must not undo the installation.
            try? storage.cleanAbandoned(replacement)
        }
        return entry
    }

    /// Remove only the version explicitly confirmed by the caller.
    func remove(id: String, version: Int) throws {
        try requireWorker()
        guard mutation.try() else { throw OfflineMapError.unavailable }
        defer { mutation.unlock() }
        try withState {
            let current = try loadLocked()
            guard let entry = current.first(where: { $0.identity.id == id }) else { return }
            guard entry.identity.version == version else { throw OfflineMapError.invalidPackage }
            let replacement = current.filter { $0.identity.id != id }
            let storage = try storageLocked()
            closeReaderLocked(id)
            try storage.replaceRegistry(replacement)
            installed = replacement
            try? storage.cleanAbandoned(replacement)
        }
    }

    /// Return public park data from the exact committed package, without network access.
    func parks(id: String, version: Int, expectedSha256: String) throws -> [OfflinePark]? {
        try requireWorker()
        return try withState {
            guard let entry = try loadLocked().first(where: { $0.identity.id == id }),
                  entry.identity.version == version, entry.identity.sha256 == expectedSha256 else {
                throw OfflineMapError.invalidPackage
            }
            let reader: OfflineMapPackageReader
            if let cached = readers[id] {
                reader = cached
            } else {
                if readerOrder.count >= 4, let oldest = readerOrder.first { closeReaderLocked(oldest) }
                reader = try OfflineMapPackageReader.open(config: config, identity: entry.identity)
                readers[id] = reader
            }
            readerOrder.removeAll { $0 == id }
            readerOrder.append(id)
            return try reader.parks(west: entry.bounds[0], south: entry.bounds[1], east: entry.bounds[2], north: entry.bounds[3])
        }
    }

    /// A missing tile returns nil. No network request is permitted here.
    func tile(id: String, version: Int, expectedSha256: String, z: Int, x: Int, y: Int) throws -> Data? {
        try requireWorker()
        try MapTileFormat.validateCoordinates(z: z, x: x, y: y)
        return try withState {
            guard let entry = try loadLocked().first(where: { $0.identity.id == id }) else { return nil }
            guard entry.identity.version == version, entry.identity.sha256 == expectedSha256 else {
                throw OfflineMapError.integrityFailure
            }
            guard (entry.identity.minZoom...entry.identity.maxZoom).contains(z) else { return nil }
            let reader: OfflineMapPackageReader
            if let cached = readers[id] {
                reader = cached
            } else {
                if readerOrder.count >= 4, let oldest = readerOrder.first { closeReaderLocked(oldest) }
                reader = try OfflineMapPackageReader.open(config: config, identity: entry.identity)
                readers[id] = reader
            }
            readerOrder.removeAll { $0 == id }
            readerOrder.append(id)
            return try reader.tile(z: z, x: x, y: y)
        }
    }
}
