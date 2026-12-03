import Foundation
import CoreFoundation

internal struct OfflineMapPackage: Sendable {
    let identity: OfflineMapPackageIdentity
    let name: String
    let bounds: [Double]

    var downloadPath: String {
        "/maps/offline/packages/\(identity.id)/\(identity.version).mbtiles"
    }
}

internal struct OfflineMapCatalog: Sendable {
    static let maximumBytes = 128 * 1024
    static let maximumStorageBytes: Int64 = 512 * 1024 * 1024
    private static let maximumEntries = 128
    private static let maximumLatitude = 85.0511287798066
    private static let packageKeys: Set<String> = ["id", "version", "name", "sizeBytes", "sha256", "bounds", "minZoom", "maxZoom"]

    let packages: [OfflineMapPackage]

    private static func number(_ value: Any?) throws -> Double {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
              value.doubleValue.isFinite else { throw OfflineMapError.invalidPackage }
        return value.doubleValue
    }

    private static func integer(_ value: Any?, minimum: Int64, maximum: Int64) throws -> Int64 {
        let numeric = try number(value)
        guard numeric >= Double(minimum), numeric <= Double(maximum),
              numeric.rounded(.towardZero) == numeric else { throw OfflineMapError.invalidPackage }
        return Int64(numeric)
    }

    private static func parsePackage(_ source: [String: Any]) throws -> OfflineMapPackage {
        guard Set(source.keys) == packageKeys,
              let id = source["id"] as? String,
              let name = source["name"] as? String,
              let digest = source["sha256"] as? String,
              (1...120).contains(name.utf16.count),
              name.trimmingCharacters(in: .whitespacesAndNewlines) == name,
              !name.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              let coordinates = source["bounds"] as? [Any], coordinates.count == 4 else {
            throw OfflineMapError.invalidPackage
        }
        let identity = try OfflineMapPackageIdentity(
            id: id,
            version: Int(integer(source["version"], minimum: 1, maximum: Int64(Int32.max))),
            sizeBytes: integer(source["sizeBytes"], minimum: 4096, maximum: 256 * 1024 * 1024),
            sha256: digest,
            minZoom: Int(integer(source["minZoom"], minimum: 0, maximum: 19)),
            maxZoom: Int(integer(source["maxZoom"], minimum: 0, maximum: 19))
        )
        let bounds = try coordinates.enumerated().map { index, value -> Double in
            let coordinate = try number(value)
            let maximum = index % 2 == 0 ? 180.0 : maximumLatitude
            guard abs(coordinate) <= maximum else { throw OfflineMapError.invalidPackage }
            return coordinate
        }
        guard bounds[0] < bounds[2], bounds[1] < bounds[3] else { throw OfflineMapError.invalidPackage }
        return OfflineMapPackage(identity: identity, name: name, bounds: bounds)
    }

    /// Read only from the private, atomically published installed-package registry.
    static func parseInstalled(_ bytes: Data) throws -> OfflineMapCatalog {
        let catalog = try parse(bytes)
        guard catalog.packages.reduce(Int64(0), { $0 + $1.identity.sizeBytes }) <= maximumStorageBytes else {
            throw OfflineMapError.invalidPackage
        }
        return catalog
    }

    static func encodeInstalled(_ packages: [OfflineMapPackage]) throws -> Data {
        guard packages.count <= maximumEntries else { throw OfflineMapError.invalidPackage }
        let entries: [[String: Any]] = packages.map { entry in
            let identity = entry.identity
            return ["id": identity.id, "version": identity.version, "name": entry.name,
                    "sizeBytes": identity.sizeBytes, "sha256": identity.sha256, "bounds": entry.bounds,
                    "minZoom": identity.minZoom, "maxZoom": identity.maxZoom]
        }
        let bytes = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "packages": entries], options: [.sortedKeys])
        _ = try parseInstalled(bytes)
        return bytes
    }

    /// Input must originate from the trusted native catalog transport or private registry.
    static func parse(_ bytes: Data) throws -> OfflineMapCatalog {
        guard (1...maximumBytes).contains(bytes.count), String(data: bytes, encoding: .utf8) != nil,
              let root = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              Set(root.keys) == Set(["schemaVersion", "packages"]),
              try integer(root["schemaVersion"], minimum: 1, maximum: 1) == 1,
              let entries = root["packages"] as? [[String: Any]], entries.count <= maximumEntries else {
            throw OfflineMapError.invalidPackage
        }
        var ids = Set<String>()
        let packages = try entries.map { source -> OfflineMapPackage in
            let package = try parsePackage(source)
            guard ids.insert(package.identity.id).inserted else { throw OfflineMapError.invalidPackage }
            return package
        }
        return OfflineMapCatalog(packages: packages)
    }

    func find(id: String, version: Int) -> OfflineMapPackage? {
        packages.first { $0.identity.id == id && $0.identity.version == version }
    }
}
