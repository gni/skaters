import Foundation
import CoreFoundation
import UIKit
import WebKit
import Capacitor

private final class BoundedWorker: @unchecked Sendable {
    private let queue = OperationQueue()
    private let capacity: DispatchSemaphore

    init(concurrency: Int, pending: Int) {
        queue.maxConcurrentOperationCount = concurrency
        queue.qualityOfService = .utility
        capacity = DispatchSemaphore(value: concurrency + pending)
    }

    func submit(_ operation: @escaping @Sendable () -> Void) -> Bool {
        guard capacity.wait(timeout: .now()) == .success else { return false }
        queue.addOperation { [self] in
            defer { capacity.signal() }
            operation()
        }
        return true
    }
}

// CAPPluginCall is retained only for completion. Native workers never mutate its options.
private final class PendingCall: @unchecked Sendable {
    private let call: CAPPluginCall
    init(_ call: CAPPluginCall) { self.call = call }
    func resolve(_ data: [String: Any]) { call.resolve(data) }
    func reject(_ message: String) { call.reject(message) }
}

@objc(SkatersNativePlugin)
public final class SkatersNativePlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
    public let identifier = "SkatersNativePlugin"
    public let jsName = "SkatersNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "initialize", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "apiRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mapTile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mapGeocode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "offlineMapRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "locationSocketRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingInventory", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingDetail", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingStatusIfChanged", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingStop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingStopActive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingUpload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordingDiscard", returnType: CAPPluginReturnPromise)
    ]

    private let attachment = UUID()
    private let sessionWorker = BoundedWorker(concurrency: 1, pending: 16)
    private let tileWorker = BoundedWorker(concurrency: 8, pending: 32)
    private let geocoderWorker = BoundedWorker(concurrency: 2, pending: 8)
    private let offlineMutationWorker = BoundedWorker(concurrency: 1, pending: 0)
    private let offlineReadWorker = BoundedWorker(concurrency: 2, pending: 8)
    private let offlineControlWorker = BoundedWorker(concurrency: 1, pending: 8)
    private let locationControlWorker = BoundedWorker(concurrency: 1, pending: 8)
    private let stateLock = NSLock()
    private var services: NativeServices?
    private var locationSocket: LocationSocketManager?
    private var startupAttempted = false

    deinit {
        locationSocket?.dispose()
        NativeServices.releaseAttachment(host: attachment)
    }

    private func claimStartup() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard !startupAttempted else { return false }
        startupAttempted = true
        return true
    }

    private func installServices(_ initialized: NativeServices) throws {
        let manager = initialized.liveLocationEnabled ? try initialized.createLocationSocketManager() : nil
        if let manager {
            // Initialization runs on the background session worker.
            DispatchQueue.main.sync { manager.observeApplicationLifecycle() }
        }
        stateLock.lock()
        defer { stateLock.unlock() }
        locationSocket = manager
        services = initialized
    }

    private func requireLocationSocket() throws -> LocationSocketManager {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard services?.liveLocationEnabled == true, let manager = locationSocket else {
            throw NativeServiceError.serviceUnavailable
        }
        return manager
    }

    private func requireServices() throws -> NativeServices {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard let services = services else { throw NativeServiceError.serviceUnavailable }
        return services
    }

    @discardableResult
    private func submit(_ worker: BoundedWorker, call: CAPPluginCall, operation: @escaping @Sendable () throws -> [String: Any]) -> Bool {
        let pending = PendingCall(call)
        guard worker.submit({
            do { pending.resolve(try operation()) }
            catch { pending.reject("Native request could not be completed") }
        }) else {
            call.reject("Native service busy or unavailable")
            return false
        }
        return true
    }

    @objc public func initialize(_ call: CAPPluginCall) {
        guard call.options.isEmpty, claimStartup() else {
            call.reject("Application restart required")
            return
        }
        submit(sessionWorker, call: call) { [self] in
            let initialized = try NativeServices.initialize(host: attachment)
            try installServices(initialized)
            return ["platform": "ios", "protocolVersion": 1, "ready": true,
                    "recordingEnabled": initialized.recordingEnabled,
                    "offlineMapsEnabled": initialized.offlineMapsEnabled,
                    "liveLocationEnabled": initialized.liveLocationEnabled]
        }
    }

    @objc public func locationSocketRequest(_ call: CAPPluginCall) {
        do {
            let manager = try requireLocationSocket()
            guard let options = call.options as? [String: Any], Set(options.keys) == Set(["request"]),
                  let value = options["request"] as? [String: Any] else {
                throw NativeServiceError.invalidRequest
            }
            let request = try LocationSocketCommand.parse(value)
            let opening: Bool
            switch request {
            case .close(let id):
                manager.close(id: id)
                call.resolve(["accepted": true])
                return
            case .open(let id, _):
                try manager.reserve(id: id)
                opening = true
            default:
                opening = false
            }
            let accepted = submit(opening ? sessionWorker : locationControlWorker, call: call) { [self] in
                do {
                    guard try requireLocationSocket() === manager else { throw NativeServiceError.serviceUnavailable }
                    return try LocationSocketCommand.execute(request, manager: manager, sessions: requireServices().sessions)
                } catch {
                    if opening { manager.close(id: request.id) }
                    throw error
                }
            }
            if !accepted && opening { manager.close(id: request.id) }
        } catch { call.reject("Invalid or unavailable location request") }
    }

    @objc public func apiRequest(_ call: CAPPluginCall) {
        do {
            _ = try requireServices()
            guard let options = call.options as? [String: Any], Set(options.keys) == Set(["request"]),
                  let value = options["request"] as? [String: Any],
                  Set(value.keys) == Set(["method", "path", "headers", "body"]),
                  let method = value["method"] as? String, let path = value["path"] as? String,
                  let headers = value["headers"] as? [String: String] else {
                throw NativeServiceError.invalidRequest
            }
            let body: String?
            if value["body"] is NSNull { body = nil }
            else if let text = value["body"] as? String { body = text }
            else { throw NativeServiceError.invalidRequest }
            let request = try NativeRequest(method: method, path: path, headers: headers, body: body)
            // NativeRequest is immutable after validation and is consumed by one worker.
            let work = RequestWork(request)
            submit(sessionWorker, call: call) { [self] in
                let response = try requireServices().sessions.process(work.request)
                let body: Any = response.body.map { $0 as Any } ?? NSNull()
                return ["status": response.status, "headers": response.headers, "body": body]
            }
        } catch { call.reject("Invalid or unavailable native API request") }
    }

    @objc public func mapTile(_ call: CAPPluginCall) {
        do {
            _ = try requireServices()
            guard let options = call.options as? [String: Any], Set(options.keys) == Set(["z", "x", "y"]) else {
                throw NativeServiceError.invalidRequest
            }
            let z = try integer(options["z"])
            let x = try integer(options["x"])
            let y = try integer(options["y"])
            submit(tileWorker, call: call) { [self] in
                ["encoded": try requireServices().maps.tile(z: z, x: x, y: y)]
            }
        } catch { call.reject("Invalid map tile request") }
    }

    @objc public func offlineMapRequest(_ call: CAPPluginCall) {
        do {
            guard try requireServices().offlineMapsEnabled,
                  let options = call.options as? [String: Any], Set(options.keys) == Set(["request"]),
                  let source = options["request"] as? [String: Any] else {
                throw NativeServiceError.invalidRequest
            }
            let request = try OfflineMapCommand.parse(source)
            let worker: BoundedWorker
            switch request {
            case .install, .remove: worker = offlineMutationWorker
            case .cancel, .progress: worker = offlineControlWorker
            case .tile: worker = tileWorker
            case .catalog, .installed, .parks: worker = offlineReadWorker
            }
            submit(worker, call: call) { [self] in
                let native = try requireServices()
                guard native.offlineMapsEnabled else { throw NativeServiceError.serviceUnavailable }
                return try OfflineMapCommand.execute(native: native, request: request)
            }
        } catch { call.reject("Invalid or unavailable offline map request") }
    }

    @objc public func mapGeocode(_ call: CAPPluginCall) {
        do {
            _ = try requireServices()
            guard let options = call.options as? [String: Any], Set(options.keys) == Set(["operation", "query"]),
                  let operation = options["operation"] as? String, ["search", "reverse"].contains(operation),
                  let query = options["query"] as? String, query.utf8.count <= 4096 else {
                throw NativeServiceError.invalidRequest
            }
            submit(geocoderWorker, call: call) { [self] in
                let result = try requireServices().maps.geocode(operation: operation, query: query)
                return ["status": result.status, "body": result.body]
            }
        } catch { call.reject("Invalid geocoder request") }
    }

    @objc public func openExternal(_ call: CAPPluginCall) {
        do {
            _ = try requireServices()
            guard let options = call.options as? [String: Any], Set(options.keys) == Set(["destination"]),
                  let value = options["destination"] as? [String: Any] else {
                throw NativeServiceError.invalidRequest
            }
            let url = try ExternalLinks.destination(value)
            let pending = PendingCall(call)
            DispatchQueue.main.async {
                guard UIApplication.shared.applicationState == .active else {
                    pending.reject("Application unavailable")
                    return
                }
                UIApplication.shared.open(url, options: [:]) { success in
                    if success { pending.resolve([:]) }
                    else { pending.reject("Unable to open external destination") }
                }
            }
        } catch { call.reject("Invalid external destination") }
    }

    /// External destinations must use the restricted openExternal command.
    public override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard navigationAction.targetFrame?.isMainFrame == true,
              let destination = navigationAction.request.url?.absoluteString,
              ["capacitor://localhost", "capacitor://localhost/", "capacitor://localhost/index.html"].contains(destination) else {
            return NSNumber(value: true)
        }
        return nil
    }

    private func requireRecordingServices() throws -> NativeServices {
        let services = try requireServices()
        guard services.recordingEnabled else { throw NativeServiceError.serviceUnavailable }
        return services
    }

    private func recordingOptions(_ call: CAPPluginCall, keys: Set<String>) throws -> (String, [String: Any]) {
        _ = try requireRecordingServices()
        guard let options = call.options as? [String: Any], Set(options.keys) == keys,
              let binding = options["binding"] as? String, validHex(binding, length: 64) else {
            throw NativeServiceError.invalidRequest
        }
        return (binding, options)
    }

    private func recordingRideId(_ options: [String: Any]) throws -> String {
        guard let value = options["clientRideId"] as? String else { throw NativeServiceError.invalidRequest }
        return try canonicalRideUuid(value)
    }

    private func recordingRevision(_ options: [String: Any]) throws -> Int64 {
        let value = try ExternalLinks.coordinate(options["revision"], maximum: 9007199254740991)
        guard value >= 0, value.rounded(.towardZero) == value else { throw NativeServiceError.invalidRequest }
        return Int64(value)
    }

    private func recordingSnapshot(_ draft: RideDraft?) -> [String: Any] {
        guard let draft = draft else { return ["draft": NSNull()] }
        let path: [[Any]] = draft.points.map { [$0.latitude, $0.longitude, $0.recordedAt] }
        let value: [String: Any] = [
            "clientRideId": draft.rideId,
            "startedAt": draft.startedAt,
            "stoppedAt": draft.stoppedAt.map { $0 as Any } ?? NSNull(),
            "stopReason": draft.stopReason.map { $0.rawValue as Any } ?? NSNull(),
            "updatedAt": draft.updatedAt,
            "revision": draft.revision,
            "title": draft.title,
            "path": path,
            "isRecording": draft.isRecording,
            "canUpload": draft.canUpload,
            "uploadFrozen": draft.uploadFrozen
        ]
        return ["draft": value]
    }

    @objc public func recordingInventory(_ call: CAPPluginCall) {
        do {
            let (binding, _) = try recordingOptions(call, keys: ["binding"])
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                return try native.sessions.withRecordingInventoryOwner(binding: binding) { owner, localStartAuthorized -> [String: Any] in
                    let inventory = try native.recording.inventory(owner: owner)
                    let drafts: [[String: Any]] = inventory.drafts.map { draft in
                        ["clientRideId": draft.rideId,
                         "startedAt": draft.startedAt,
                         "stoppedAt": draft.stoppedAt.map { $0 as Any } ?? NSNull(),
                         "revision": draft.revision,
                         "title": draft.title,
                         "uploadFrozen": draft.uploadFrozen,
                         "pointCount": draft.pointCount]
                    }
                    return ["drafts": drafts, "canStart": inventory.canStart,
                            "canStartLocal": inventory.canStart && localStartAuthorized]
                }
            }
        } catch { call.reject("Native recording unavailable") }
    }

    @objc public func recordingDetail(_ call: CAPPluginCall) {
        do {
            let (binding, options) = try recordingOptions(call, keys: ["binding", "clientRideId"])
            let rideId = try recordingRideId(options)
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                return try native.sessions.withRecordingOwner(binding: binding, requireServerConfirmation: false) { owner in
                    recordingSnapshot(try native.recording.load(owner: owner, rideId: rideId))
                }
            }
        } catch { call.reject("Native recording unavailable") }
    }

    @objc public func recordingState(_ call: CAPPluginCall) {
        do {
            let (binding, _) = try recordingOptions(call, keys: ["binding"])
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                return try native.sessions.withRecordingOwner(binding: binding, requireServerConfirmation: false) { owner in
                    ["isRecording": try native.recording.isRecording(owner: owner)]
                }
            }
        } catch { call.reject("Native recording unavailable") }
    }

    @objc public func recordingStatusIfChanged(_ call: CAPPluginCall) {
        do {
            let (binding, options) = try recordingOptions(call, keys: ["binding", "clientRideId", "revision"])
            let rideId = try recordingRideId(options)
            let revision = try recordingRevision(options)
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                return try native.sessions.withRecordingOwner(binding: binding, requireServerConfirmation: false) { owner -> [String: Any] in
                    let result = try native.recording.loadIfChanged(owner: owner, rideId: rideId, revision: revision)
                    return result.unchanged ? ["unchanged": true] : recordingSnapshot(result.draft)
                }
            }
        } catch { call.reject("Native recording unavailable") }
    }

    @objc public func recordingStatus(_ call: CAPPluginCall) {
        do {
            let (binding, _) = try recordingOptions(call, keys: ["binding"])
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                return try native.sessions.withRecordingOwner(binding: binding, requireServerConfirmation: false) { owner in
                    recordingSnapshot(try native.recording.load(owner: owner))
                }
            }
        } catch { call.reject("Native recording unavailable") }
    }

    @objc public func recordingStart(_ call: CAPPluginCall) {
        do {
            let (binding, options) = try recordingOptions(call, keys: ["binding", "localOnly"])
            guard let localOnly = options["localOnly"] as? NSNumber,
                  CFGetTypeID(localOnly) == CFBooleanGetTypeID() else {
                throw NativeServiceError.invalidRequest
            }
            let useLocalAuthorization = localOnly.boolValue
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                return try native.sessions.withRecordingStartOwner(binding: binding, localOnly: useLocalAuthorization) { owner in
                    let draft = try native.recording.start(owner: owner)
                    return ["clientRideId": draft.rideId, "startedAt": draft.startedAt, "ready": true]
                }
            }
        } catch { call.reject("Native recording unavailable") }
    }

    @objc public func recordingStop(_ call: CAPPluginCall) {
        do {
            let (binding, options) = try recordingOptions(call, keys: ["binding", "clientRideId"])
            let rideId = try recordingRideId(options)
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                try native.sessions.stopRecordingForBinding(binding: binding) { owner in
                    try native.recording.stop(owner: owner, rideId: rideId)
                }
                return ["stopped": true]
            }
        } catch { call.reject("Invalid recording stop request") }
    }

    @objc public func recordingStopActive(_ call: CAPPluginCall) {
        do {
            let (binding, _) = try recordingOptions(call, keys: ["binding"])
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                try native.sessions.stopRecordingForBinding(binding: binding) { owner in
                    try native.recording.stopActive(owner: owner)
                }
                return ["stopped": true]
            }
        } catch { call.reject("Invalid recording stop request") }
    }

    @objc public func recordingUpload(_ call: CAPPluginCall) {
        do {
            let (binding, options) = try recordingOptions(call, keys: ["binding", "clientRideId", "revision", "title"])
            let rideId = try recordingRideId(options)
            let revision = try recordingRevision(options)
            guard let title = options["title"] as? String else { throw NativeServiceError.invalidRequest }
            try RideUpload.validateTitle(title)
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                let (status, savedId) = try native.sessions.uploadRecording(binding: binding, prepare: { owner in
                    try native.recording.freezeUpload(owner: owner, rideId: rideId, revision: revision, title: title)
                }, acknowledge: { owner, upload in
                    try native.recording.acknowledgeUpload(owner: owner, upload: upload)
                })
                return ["status": status, "savedRideId": savedId.map { $0 as Any } ?? NSNull()]
            }
        } catch { call.reject("Invalid recording upload request") }
    }

    @objc public func recordingDiscard(_ call: CAPPluginCall) {
        do {
            let (binding, options) = try recordingOptions(call, keys: ["binding", "clientRideId", "revision", "confirmed"])
            let rideId = try recordingRideId(options)
            let revision = try recordingRevision(options)
            guard let confirmed = options["confirmed"] as? NSNumber,
                  CFGetTypeID(confirmed) == CFBooleanGetTypeID(), confirmed.boolValue else {
                throw NativeServiceError.invalidRequest
            }
            submit(sessionWorker, call: call) { [self] in
                let native = try requireRecordingServices()
                try native.sessions.withRecordingOwner(binding: binding, requireServerConfirmation: false) { owner in
                    try native.recording.discard(owner: owner, rideId: rideId, revision: revision)
                }
                return ["discarded": true]
            }
        } catch { call.reject("Invalid recording discard request") }
    }

    private func integer(_ value: Any?) throws -> Int {
        let number = try ExternalLinks.coordinate(value, maximum: Double(Int32.max))
        guard number >= 0, number.rounded(.towardZero) == number else { throw NativeServiceError.invalidRequest }
        return Int(number)
    }
}

private final class RequestWork: @unchecked Sendable {
    let request: NativeRequest
    init(_ request: NativeRequest) { self.request = request }
}
