import Foundation
import CoreFoundation

internal enum ExternalLinks {
    static func coordinate(_ value: Any?, maximum: Double) throws -> Double {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite, abs(number.doubleValue) <= maximum else {
            throw NativeServiceError.invalidRequest
        }
        return number.doubleValue
    }

    static func destination(_ value: [String: Any]) throws -> URL {
        guard let kind = value["kind"] as? String else { throw NativeServiceError.invalidRequest }
        let keys = Set(value.keys)
        let base: String
        var parameters: [URLQueryItem] = []
        var fragment: String?
        switch kind {
        case "openstreetmap_copyright":
            guard keys == Set(["kind"]) else { throw NativeServiceError.invalidRequest }
            base = "https://www.openstreetmap.org/copyright"
        case "leaflet":
            guard keys == Set(["kind"]) else { throw NativeServiceError.invalidRequest }
            base = "https://leafletjs.com/"
        case "park_map", "park_directions":
            guard keys == Set(["kind", "latitude", "longitude"]) else { throw NativeServiceError.invalidRequest }
            let lat = try coordinate(value["latitude"], maximum: 90)
            let lon = try coordinate(value["longitude"], maximum: 180)
            if kind == "park_map" {
                base = "https://www.openstreetmap.org/"
                parameters = [URLQueryItem(name: "mlat", value: String(lat)), URLQueryItem(name: "mlon", value: String(lon))]
                fragment = "map=17/\(lat)/\(lon)"
            } else {
                base = "https://www.google.com/maps/dir/"
                parameters = [URLQueryItem(name: "api", value: "1"), URLQueryItem(name: "destination", value: "\(lat),\(lon)")]
            }
        default: throw NativeServiceError.invalidRequest
        }
        guard var components = URLComponents(string: base) else { throw NativeServiceError.invalidRequest }
        if !parameters.isEmpty { components.queryItems = parameters }
        components.fragment = fragment
        guard let url = components.url else { throw NativeServiceError.invalidRequest }
        return url
    }
}
