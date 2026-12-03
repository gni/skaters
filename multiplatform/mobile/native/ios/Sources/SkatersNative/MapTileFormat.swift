import Foundation

internal enum MapTileFormat {
    static let maximumBytes = 512 * 1024
    private static let signature: [UInt8] = [137, 80, 78, 71, 13, 10, 26, 10]
    private static let header: [UInt8] = [0, 0, 0, 13, 73, 72, 68, 82]

    static func validateCoordinates(z: Int, x: Int, y: Int) throws {
        guard (0...19).contains(z), x >= 0, y >= 0, x < (1 << z), y < (1 << z) else {
            throw NativeServiceError.invalidRequest
        }
    }

    static func tmsRow(z: Int, x: Int, y: Int) throws -> Int {
        try validateCoordinates(z: z, x: x, y: y)
        return (1 << z) - 1 - y
    }

    static func requireValidPng(_ bytes: Data) throws {
        guard (33...maximumBytes).contains(bytes.count), Array(bytes.prefix(8)) == signature,
              Array(bytes.dropFirst(8).prefix(8)) == header else { throw NativeServiceError.invalidResponse }
        func dimension(_ offset: Int) -> UInt32 {
            bytes.dropFirst(offset).prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        }
        guard (1...512).contains(dimension(16)), (1...512).contains(dimension(20)) else {
            throw NativeServiceError.invalidResponse
        }
    }
}
