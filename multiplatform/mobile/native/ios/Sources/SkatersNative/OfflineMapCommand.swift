import Foundation
import CoreFoundation

internal enum OfflineMapRequest: Sendable {
    case catalog
    case installed
    case install(id: String, version: Int, sha256: String, sizeBytes: Int64, allowMetered: Bool)
    case progress
    case cancel(transferId: String)
    case remove(id: String, version: Int)
    case tile(id: String, version: Int, sha256: String, z: Int, x: Int, y: Int)
    case parks(id: String, version: Int, sha256: String)
}

internal enum OfflineMapCommand {
    private static func fields(_ source: [String: Any], _ names: String...) throws {
        guard Set(source.keys) == Set(names) else { throw NativeServiceError.invalidRequest }
    }

    private static func text(_ source: [String: Any], _ name: String) throws -> String {
        guard let value = source[name] as? String else { throw NativeServiceError.invalidRequest }
        return value
    }

    private static func region(_ source: [String: Any]) throws -> String {
        let id = try text(source, "id")
        let reserved = ["con", "prn", "aux", "nul"].contains(id) ||
            (1...9).contains { id == "com\($0)" || id == "lpt\($0)" }
        guard !reserved else { throw NativeServiceError.invalidRequest }
        let bytes = Array(id.utf8)
        func alphanumeric(_ value: UInt8) -> Bool { (48...57).contains(value) || (97...122).contains(value) }
        guard (1...64).contains(bytes.count), let first = bytes.first, let last = bytes.last,
              alphanumeric(first), alphanumeric(last), bytes.allSatisfy({ alphanumeric($0) || $0 == 45 }) else {
            throw NativeServiceError.invalidRequest
        }
        return id
    }

    private static func integer(_ source: [String: Any], _ name: String, minimum: Int, maximum: Int) throws -> Int {
        guard let value = source[name] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else {
            throw NativeServiceError.invalidRequest
        }
        let number = value.doubleValue
        guard number.isFinite, number >= Double(minimum), number <= Double(maximum),
              number.rounded(.towardZero) == number else { throw NativeServiceError.invalidRequest }
        return Int(number)
    }

    private static func version(_ source: [String: Any]) throws -> Int {
        try integer(source, "version", minimum: 1, maximum: Int(Int32.max))
    }

    private static func checksum(_ source: [String: Any]) throws -> String {
        let value = try text(source, "sha256")
        guard value.utf8.count == 64, value.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw NativeServiceError.invalidRequest
        }
        return value
    }

    static func parse(_ source: [String: Any]) throws -> OfflineMapRequest {
        switch try text(source, "operation") {
        case "catalog":
            try fields(source, "operation")
            return .catalog
        case "installed":
            try fields(source, "operation")
            return .installed
        case "install":
            try fields(source, "operation", "id", "version", "sha256", "sizeBytes", "allowMetered")
            guard let consent = source["allowMetered"] as? NSNumber, CFGetTypeID(consent) == CFBooleanGetTypeID() else {
                throw NativeServiceError.invalidRequest
            }
            return .install(id: try region(source), version: try version(source), sha256: try checksum(source),
                            sizeBytes: Int64(try integer(source, "sizeBytes", minimum: 4096, maximum: 256 * 1024 * 1024)),
                            allowMetered: consent.boolValue)
        case "progress":
            try fields(source, "operation")
            return .progress
        case "cancel":
            try fields(source, "operation", "transferId")
            let id = try text(source, "transferId")
            guard id.utf8.count == 36, let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id else {
                throw NativeServiceError.invalidRequest
            }
            return .cancel(transferId: id)
        case "remove":
            try fields(source, "operation", "id", "version", "confirmed")
            guard let confirmed = source["confirmed"] as? NSNumber,
                  CFGetTypeID(confirmed) == CFBooleanGetTypeID(), confirmed.boolValue else {
                throw NativeServiceError.invalidRequest
            }
            return .remove(id: try region(source), version: try version(source))
        case "parks":
            try fields(source, "operation", "id", "version", "sha256")
            return .parks(id: try region(source), version: try version(source), sha256: try checksum(source))
        case "tile":
            try fields(source, "operation", "id", "version", "sha256", "z", "x", "y")
            let z = try integer(source, "z", minimum: 0, maximum: 19)
            let x = try integer(source, "x", minimum: 0, maximum: (1 << z) - 1)
            let y = try integer(source, "y", minimum: 0, maximum: (1 << z) - 1)
            return .tile(id: try region(source), version: try version(source), sha256: try checksum(source), z: z, x: x, y: y)
        default:
            throw NativeServiceError.invalidRequest
        }
    }

    private static func packageJson(_ entry: OfflineMapPackage) -> [String: Any] {
        let identity = entry.identity
        return ["id": identity.id, "version": identity.version, "name": entry.name,
                "sizeBytes": identity.sizeBytes, "sha256": identity.sha256, "bounds": entry.bounds,
                "minZoom": identity.minZoom, "maxZoom": identity.maxZoom]
    }

    private static func catalogJson(_ packages: [OfflineMapPackage]) -> [String: Any] {
        ["schemaVersion": 1, "packages": packages.map(packageJson)]
    }

    /// The plugin must check the trusted capability and dispatch on a bounded worker.
    static func execute(native: NativeServices, request: OfflineMapRequest) throws -> [String: Any] {
        let manager = native.offlineMaps
        switch request {
        case .catalog:
            return ["catalog": catalogJson(try native.maps.offlineCatalog().packages)]
        case .installed:
            return ["catalog": catalogJson(try manager.installedPackages())]
        case .install(let id, let version, let sha256, let sizeBytes, let allowMetered):
            return ["package": packageJson(try manager.install(id: id, version: version, expectedSha256: sha256, expectedSizeBytes: sizeBytes, allowMetered: allowMetered))]
        case .progress:
            guard let status = manager.progress() else { return ["progress": NSNull()] }
            return ["progress": ["transferId": status.transferId, "regionId": status.regionId,
                                  "version": status.version, "receivedBytes": status.receivedBytes,
                                  "totalBytes": status.totalBytes, "publishing": status.publishing]]
        case .cancel(let transferId):
            return ["cancelled": manager.cancel(transferId: transferId)]
        case .remove(let id, let version):
            try manager.remove(id: id, version: version)
            return ["removed": true]
        case .parks(let id, let version, let sha256):
            guard let parks = try manager.parks(id: id, version: version, expectedSha256: sha256) else {
                return ["parks": NSNull()]
            }
            let values: [[String: Any]] = parks.map { park in
                ["id": park.id, "name": park.name, "latitude": park.latitude,
                 "longitude": park.longitude, "country_code": park.countryCode.map { $0 as Any } ?? NSNull(),
                 "status": "verified"]
            }
            return ["parks": values]
        case .tile(let id, let version, let sha256, let z, let x, let y):
            let bytes = try manager.tile(id: id, version: version, expectedSha256: sha256, z: z, x: x, y: y)
            let encoded: Any = bytes.map { $0.base64EncodedString() as Any } ?? NSNull()
            return ["encoded": encoded]
        }
    }
}
