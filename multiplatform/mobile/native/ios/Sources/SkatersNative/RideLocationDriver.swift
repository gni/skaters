import Foundation
import UIKit
@preconcurrency import CoreLocation

/// Main-thread owner of the explicit private recording location manager.
@MainActor
internal final class RideLocationDriver: NSObject, @preconcurrency CLLocationManagerDelegate {
    static let shared = RideLocationDriver()

    private var manager: CLLocationManager?
    private var ticket: RideLocationTicket?
    private var samples: (@Sendable (String, [RidePoint]) -> Void)?
    private var interrupted: (@Sendable (String, RideStopReason) -> Void)?

    private override init() { super.init() }

    private func hasPermission(_ manager: CLLocationManager) -> Bool {
        let status = manager.authorizationStatus
        return (status == .authorizedWhenInUse || status == .authorizedAlways) &&
            manager.accuracyAuthorization == .fullAccuracy
    }

    func canStart() -> Bool {
        guard UIApplication.shared.applicationState == .active,
              manager == nil || ticket?.isValid == false,
              let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String],
              modes.contains("location") else { return false }
        return hasPermission(CLLocationManager())
    }

    func start(ticket: RideLocationTicket,
               samples: @escaping @Sendable (String, [RidePoint]) -> Void,
               interrupted: @escaping @Sendable (String, RideStopReason) -> Void) {
        if let previous = self.ticket, !previous.isValid { stop(rideId: previous.rideId) }
        guard manager == nil, ticket.isValid,
              UIApplication.shared.applicationState == .active,
              let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String],
              modes.contains("location") else {
            ticket.invalidate()
            interrupted(ticket.rideId, .locationUnavailable)
            return
        }
        let location = CLLocationManager()
        guard hasPermission(location) else {
            ticket.invalidate()
            interrupted(ticket.rideId, .permissionLost)
            return
        }
        self.ticket = ticket
        self.samples = samples
        self.interrupted = interrupted
        self.manager = location
        location.delegate = self
        location.desiredAccuracy = kCLLocationAccuracyBest
        location.distanceFilter = kCLDistanceFilterNone
        location.activityType = .fitness
        location.pausesLocationUpdatesAutomatically = false
        location.showsBackgroundLocationIndicator = true
        location.allowsBackgroundLocationUpdates = true
        guard ticket.isValid else {
            stop(rideId: ticket.rideId)
            return
        }
        location.startUpdatingLocation()
        if !ticket.acknowledge() { stop(rideId: ticket.rideId) }
    }

    func stop(rideId: String) {
        guard ticket?.rideId == rideId else { return }
        ticket?.invalidate()
        manager?.stopUpdatingLocation()
        manager?.allowsBackgroundLocationUpdates = false
        manager?.delegate = nil
        manager = nil
        ticket = nil
        samples = nil
        interrupted = nil
    }

    private func fail(_ reason: RideStopReason) {
        guard let current = ticket else { return }
        let callback = interrupted
        stop(rideId: current.rideId)
        callback?(current.rideId, reason)
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard self.manager === manager else { return }
        if !hasPermission(manager) { fail(.permissionLost) }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard self.manager === manager, let current = ticket else { return }
        guard current.isValid else { stop(rideId: current.rideId); return }
        guard hasPermission(manager) else { fail(.permissionLost); return }
        // Bound each callback before transferring samples to the recording worker.
        guard locations.count <= 256 else { fail(.locationUnavailable); return }
        var points: [RidePoint] = []
        for location in locations {
            let milliseconds = location.timestamp.timeIntervalSince1970 * 1000
            guard milliseconds.isFinite, milliseconds > 0, milliseconds < 253402300800000 else { continue }
            let point = RidePoint(latitude: location.coordinate.latitude,
                                  longitude: location.coordinate.longitude,
                                  accuracy: location.horizontalAccuracy,
                                  recordedAt: Int64(milliseconds))
            if point.isValid { points.append(point) }
        }
        if !points.isEmpty { samples?(current.rideId, points) }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard self.manager === manager else { return }
        if let locationError = error as? CLError {
            if locationError.code == .locationUnknown { return }
            if locationError.code == .denied { fail(.permissionLost); return }
        }
        fail(.locationUnavailable)
    }

    func locationManagerDidPauseLocationUpdates(_ manager: CLLocationManager) {
        if self.manager === manager { fail(.locationUnavailable) }
    }
}
