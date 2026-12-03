import Foundation

internal struct GeocoderResponse {
    let status: Int
    let body: String
}

internal final class NativeMapClient {
    private let config: NativeConfig
    private let transport = RestrictedHTTPTransport(timeout: 15)

    init(config: NativeConfig) { self.config = config }

    private func get(path: String, parameters: [URLQueryItem] = [], mediaType: String, limit: Int) throws -> PrivateHTTPResponse {
        let destination = try config.destination(for: path)
        guard var components = URLComponents(url: destination, resolvingAgainstBaseURL: false) else {
            throw NativeServiceError.invalidRequest
        }
        if !parameters.isEmpty {
            components.queryItems = parameters
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        guard let url = components.url else { throw NativeServiceError.invalidRequest }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.setValue(mediaType, forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let result = try transport.execute(request, maximumBytes: limit)
        if (200...299).contains(result.status) {
            try ResponseHeaders.requireMediaType(mediaType, from: result.response)
        }
        return result
    }

    func tile(z: Int, x: Int, y: Int) throws -> String {
        try MapTileFormat.validateCoordinates(z: z, x: x, y: y)
        let result = try get(path: "/maps/tiles/\(z)/\(x)/\(y).png", mediaType: "image/png", limit: MapTileFormat.maximumBytes)
        guard result.status == 200 else { throw NativeServiceError.invalidResponse }
        try MapTileFormat.requireValidPng(result.body)
        return result.body.base64EncodedString()
    }

    /// Explicit package-management operation, never an automatic map request.
    func offlineCatalog() throws -> OfflineMapCatalog {
        let result = try get(path: "/maps/offline/catalog.json", mediaType: "application/json", limit: OfflineMapCatalog.maximumBytes)
        guard result.status == 200 else { throw OfflineMapError.unavailable }
        return try OfflineMapCatalog.parse(result.body)
    }

    func geocode(operation: String, query: String) throws -> GeocoderResponse {
        let fields = try parseQuery(query)
        let parameters: [URLQueryItem]
        switch operation {
        case "search":
            guard Set(fields.keys) == Set(["format", "q"]), fields["format"] == "json",
                  let address = fields["q"]?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !address.isEmpty, address.utf16.count <= 300,
                  !address.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else {
                throw NativeServiceError.invalidRequest
            }
            parameters = [URLQueryItem(name: "format", value: "json"), URLQueryItem(name: "q", value: address)]
        case "reverse":
            guard Set(fields.keys) == Set(["format", "lat", "lon"]), fields["format"] == "jsonv2",
                  let lat = fields["lat"].flatMap(Double.init), let lon = fields["lon"].flatMap(Double.init),
                  lat.isFinite, lon.isFinite, abs(lat) <= 90, abs(lon) <= 180 else {
                throw NativeServiceError.invalidRequest
            }
            parameters = [URLQueryItem(name: "format", value: "jsonv2"), URLQueryItem(name: "lat", value: String(lat)), URLQueryItem(name: "lon", value: String(lon))]
        default: throw NativeServiceError.invalidRequest
        }
        let response = try get(path: "/maps/geocoder/\(operation)", parameters: parameters, mediaType: "application/json", limit: 1024 * 1024)
        var body = "{}"
        if (200...299).contains(response.status), !response.body.isEmpty {
            try validateJSON(response.body)
            guard let text = String(data: response.body, encoding: .utf8) else { throw NativeServiceError.invalidResponse }
            body = text
        }
        return GeocoderResponse(status: response.status, body: body)
    }

    private func parseQuery(_ query: String) throws -> [String: String] {
        guard !query.isEmpty, query.utf8.count <= 4096, query.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw NativeServiceError.invalidRequest
        }
        var fields: [String: String] = [:]
        for pair in query.split(separator: "&", omittingEmptySubsequences: false) {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2,
                  let key = parts[0].replacingOccurrences(of: "+", with: " ").removingPercentEncoding,
                  let value = parts[1].replacingOccurrences(of: "+", with: " ").removingPercentEncoding,
                  !key.isEmpty, fields[key] == nil else { throw NativeServiceError.invalidRequest }
            fields[key] = value
        }
        return fields
    }
}
