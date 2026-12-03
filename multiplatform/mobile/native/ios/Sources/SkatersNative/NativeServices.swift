import Foundation

/// Owns the process-wide native services independently of the WebView lifecycle.
private final class InitializationGate: @unchecked Sendable {
    private let lock = NSLock()
    private var attempted = false
    private var attachedHost: UUID?
    private var processServices: NativeServices?

    func attach(host: UUID, create: () throws -> NativeServices) throws -> NativeServices {
        guard !Thread.isMainThread else { throw NativeServiceError.serviceUnavailable }
        lock.lock()
        defer { lock.unlock() }
        guard attachedHost == nil else { throw NativeServiceError.restartRequired }
        if let existing = processServices {
            try existing.sessions.prepareForReattachment()
            attachedHost = host
            return existing
        }
        guard !attempted else { throw NativeServiceError.restartRequired }
        attempted = true
        let services = try create()
        processServices = services
        attachedHost = host
        return services
    }

    func release(host: UUID) {
        lock.lock()
        defer { lock.unlock() }
        if attachedHost == host { attachedHost = nil }
    }
}

internal final class NativeServices {
    private static let gate = InitializationGate()
    let sessions: SessionCoordinator
    let maps: NativeMapClient
    let offlineMaps: OfflineMapManager
    let offlineMapsEnabled: Bool
    let recording: RecordingRuntime
    let recordingEnabled: Bool
    let liveLocationEnabled: Bool
    private let config: NativeConfig

    private init(sessions: SessionCoordinator, maps: NativeMapClient, offlineMaps: OfflineMapManager, offlineMapsEnabled: Bool, recording: RecordingRuntime, recordingEnabled: Bool, config: NativeConfig, liveLocationEnabled: Bool) {
        self.sessions = sessions
        self.maps = maps
        self.offlineMaps = offlineMaps
        self.offlineMapsEnabled = offlineMapsEnabled
        self.recording = recording
        self.recordingEnabled = recordingEnabled
        self.config = config
        self.liveLocationEnabled = liveLocationEnabled
    }

    func createLocationSocketManager() throws -> LocationSocketManager {
        guard liveLocationEnabled else { throw NativeServiceError.serviceUnavailable }
        return try LocationSocketManager(config: config)
    }

    static func initialize(host: UUID) throws -> NativeServices {
        try gate.attach(host: host) {
            let config = try NativeConfig.load()
            let store = try KeychainCredentialStore(origin: config.canonicalOrigin, cookieName: config.names.access)
            try store.verifyAvailable()
            let recording = RecordingRuntime()
            let sessions = try SessionCoordinator.start(config: config, store: store, stopRecording: recording.stopForSessionChange, eraseAccountDrafts: recording.eraseAccountDrafts)
            let enabled = Bundle.main.object(forInfoDictionaryKey: "SkatersRecordingEnabled") as? Bool == true
            let maps = NativeMapClient(config: config)
            let offlineMaps = OfflineMapManager(config: config, maps: maps)
            let offlineEnabled = Bundle.main.object(forInfoDictionaryKey: "SkatersOfflineMapsEnabled") as? Bool == true
            let liveLocationEnabled = Bundle.main.object(forInfoDictionaryKey: "SkatersLiveLocationEnabled") as? Bool == true
            return NativeServices(sessions: sessions, maps: maps, offlineMaps: offlineMaps, offlineMapsEnabled: offlineEnabled, recording: recording, recordingEnabled: enabled, config: config, liveLocationEnabled: liveLocationEnabled)
        }
    }

    static func releaseAttachment(host: UUID) {
        gate.release(host: host)
    }
}
