"""Validation for user-submitted, privately stored GPS ride tracks."""

from collections import deque
from collections.abc import Sequence
from datetime import datetime
from math import asin, cos, radians, sin, sqrt

MAX_RIDE_POINTS = 5_000
MAX_RIDE_SPEED_KMH = 55.0
GPS_POSITION_NOISE_METERS = 25.0
GPS_SPEED_WINDOW_MS = 10_000
GPS_TIMESTAMP_GRACE_MS = 15_000
EARTH_RADIUS_METERS = 6_371_000.0


def haversine_distance_points(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    lat1_rad = radians(lat1)
    lat2_rad = radians(lat2)
    delta_lat = radians(lat2 - lat1)
    delta_lon = radians(lon2 - lon1)
    a = sin(delta_lat / 2) ** 2 + cos(lat1_rad) * cos(lat2_rad) * sin(delta_lon / 2) ** 2
    return 2 * EARTH_RADIUS_METERS * asin(sqrt(min(1.0, max(0.0, a))))


def validate_ride_points(
    points: Sequence[tuple[float, float, int]], start_time: datetime, end_time: datetime
) -> None:
    """Reject contradictory timestamps and implausible GPS jumps.

    Coordinates are latitude/longitude and timestamps are Unix milliseconds.
    This detects obvious abuse; it cannot certify that a ride actually occurred.
    """
    if not 2 <= len(points) <= MAX_RIDE_POINTS:
        raise ValueError(f"A ride must contain 2 to {MAX_RIDE_POINTS} GPS points")
    start_ms = int(start_time.timestamp() * 1_000)
    end_ms = int(end_time.timestamp() * 1_000)
    previous: tuple[float, float, int] | None = None
    cumulative_meters = 0.0
    first_timestamp_ms = points[0][2]
    speed_meters_per_second = MAX_RIDE_SPEED_KMH / 3.6
    recent_points: deque[tuple[int, float]] = deque()

    for lat, lon, timestamp_ms in points:
        if not start_ms - GPS_TIMESTAMP_GRACE_MS <= timestamp_ms <= end_ms + GPS_TIMESTAMP_GRACE_MS:
            raise ValueError("GPS timestamps must lie within the ride's time range")
        if previous is not None:
            old_lat, old_lon, old_ms = previous
            elapsed_ms = timestamp_ms - old_ms
            if elapsed_ms <= 0:
                raise ValueError("GPS timestamps must be strictly increasing")
            meters = haversine_distance_points(old_lat, old_lon, lat, lon)
            allowed_meters = GPS_POSITION_NOISE_METERS + speed_meters_per_second * elapsed_ms / 1_000
            if meters > allowed_meters:
                raise ValueError("GPS track contains an implausibly fast movement")
            cumulative_meters += meters

        # Count every segment, including reversals; checking only the net
        # displacement would allow rapid back-and-forth GPS jumps.
        while recent_points and timestamp_ms - recent_points[0][0] > GPS_SPEED_WINDOW_MS:
            recent_points.popleft()
        if recent_points:
            anchor_ms, anchor_distance = recent_points[0]
            window_distance = cumulative_meters - anchor_distance
            window_budget = (
                2 * GPS_POSITION_NOISE_METERS
                + speed_meters_per_second * (timestamp_ms - anchor_ms) / 1_000
            )
            if window_distance > window_budget:
                raise ValueError("GPS track contains an implausibly fast movement")

        total_budget = (
            2 * GPS_POSITION_NOISE_METERS
            + speed_meters_per_second * (timestamp_ms - first_timestamp_ms) / 1_000
        )
        if cumulative_meters > total_budget:
            raise ValueError("GPS track contains an implausibly fast movement")

        recent_points.append((timestamp_ms, cumulative_meters))
        previous = lat, lon, timestamp_ms
