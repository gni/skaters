import Foundation
import CoreFoundation

internal enum LocationSocketRequest: Sendable {
    case open(id: String, binding: String)
    case poll(id: String)
    case setBroadcasting(id: String, enabled: Bool)
    case sendPosition(id: String, latitude: Double, longitude: Double)
    case close(id: String)

    var id: String {
        switch self {
        case .open(let id, _), .poll(let id), .setBroadcasting(let id, _),
             .sendPosition(let id, _, _), .close(let id): return id
        }
    }
}

internal enum LocationSocketCommand {
    private static func fields(_ source: [String: Any], _ expected: String...) throws {
        guard Set(source.keys) == Set(expected) else { throw NativeServiceError.invalidRequest }
    }

    private static func text(_ source: [String: Any], _ key: String) throws -> String {
        guard let value = source[key] as? String else { throw NativeServiceError.invalidRequest }
        return value
    }

    private static func coordinate(_ source: [String: Any], _ key: String, maximum: Double) throws -> Double {
        guard let value = source[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else {
            throw NativeServiceError.invalidRequest
        }
        let coordinate = value.doubleValue
        guard coordinate.isFinite, (-maximum...maximum).contains(coordinate) else {
            throw NativeServiceError.invalidRequest
        }
        return coordinate
    }

    static func parse(_ source: [String: Any]) throws -> LocationSocketRequest {
        let id = try text(source, "id")
        guard id.utf8.count == 36, let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id else {
            throw NativeServiceError.invalidRequest
        }
        switch try text(source, "operation") {
        case "open":
            try fields(source, "operation", "id", "binding")
            let binding = try text(source, "binding")
            guard validHex(binding, length: 64) else { throw NativeServiceError.invalidRequest }
            return .open(id: id, binding: binding)
        case "poll":
            try fields(source, "operation", "id")
            return .poll(id: id)
        case "setBroadcasting":
            try fields(source, "operation", "id", "enabled")
            guard let enabled = source["enabled"] as? NSNumber, CFGetTypeID(enabled) == CFBooleanGetTypeID() else {
                throw NativeServiceError.invalidRequest
            }
            return .setBroadcasting(id: id, enabled: enabled.boolValue)
        case "sendPosition":
            try fields(source, "operation", "id", "latitude", "longitude")
            return .sendPosition(id: id, latitude: try coordinate(source, "latitude", maximum: 90),
                                 longitude: try coordinate(source, "longitude", maximum: 180))
        case "close":
            try fields(source, "operation", "id")
            return .close(id: id)
        default:
            throw NativeServiceError.invalidRequest
        }
    }

    static func execute(_ request: LocationSocketRequest, manager: LocationSocketManager,
                        sessions: SessionCoordinator) throws -> [String: Any] {
        switch request {
        case .open(let id, let binding):
            try manager.open(id: id, binding: binding, sessions: sessions)
            return ["accepted": true]
        case .poll(let id):
            let snapshot = manager.poll(id: id)
            return ["state": snapshot.state, "messages": snapshot.messages]
        case .setBroadcasting(let id, let enabled):
            return ["accepted": manager.setBroadcasting(id: id, enabled: enabled)]
        case .sendPosition(let id, let latitude, let longitude):
            return ["accepted": try manager.sendPosition(id: id, latitude: latitude, longitude: longitude)]
        case .close(let id):
            manager.close(id: id)
            return ["accepted": true]
        }
    }
}
