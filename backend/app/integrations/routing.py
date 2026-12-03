import json
from http.client import HTTPException as HTTPProtocolError
from math import asin, cos, radians, sin, sqrt
from threading import BoundedSemaphore, Lock
from time import monotonic
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError

from app.config import settings
from app.shared import contracts as schemas
from app.shared.http.deadline_http import DeadlineRequests
from app.shared.security.rate_limit import auth_attempt_budget


class ParkRouteRequest(BaseModel, extra="forbid"):
    latitude: schemas.Latitude
    longitude: schemas.Longitude
    mode: Literal["walking", "cycling"]


class ParkRoute(BaseModel):
    distance_m: float = Field(ge=0, allow_inf_nan=False)
    duration_s: float = Field(ge=0, allow_inf_nan=False)
    path: list[tuple[schemas.Latitude, schemas.Longitude]] = Field(min_length=2)


_ROUTE_ACCOUNT_ATTEMPTS = auth_attempt_budget("routing:account", attempts=12, seconds=60)


def check_route_budget(user_id: int) -> None:
    _ROUTE_ACCOUNT_ATTEMPTS.check(user_id)


_route_requests = DeadlineRequests(2)
_route_lock = Lock()
_route_slots = BoundedSemaphore(2)
_max_route_points = 20_000
_MAX_ROUTE_RADIUS_METERS = 50_000
_next_route_at = 0.0


def calculate_route(
    payload: ParkRouteRequest,
    latitude: float,
    longitude: float,
    *,
    long_trip_detail: str = "This trip is too long for in-map directions.",
) -> ParkRoute:
    start_lat, end_lat = radians(payload.latitude), radians(latitude)
    delta_lat = end_lat - start_lat
    delta_lon = radians(longitude - payload.longitude)
    haversine = sin(delta_lat / 2) ** 2 + cos(start_lat) * cos(end_lat) * sin(delta_lon / 2) ** 2
    distance_m = 2 * 6_371_000 * asin(sqrt(min(1.0, max(0.0, haversine))))
    if distance_m > _MAX_ROUTE_RADIUS_METERS:
        raise HTTPException(
            status_code=422,
            detail="In-app directions are limited to a 50 km radius from your departure point. Choose a closer departure point.",
        )

    body = {
        "locations": [
            {"lat": payload.latitude, "lon": payload.longitude},
            {"lat": latitude, "lon": longitude},
        ],
        "costing": "pedestrian" if payload.mode == "walking" else "bicycle",
        "format": "osrm",
        "shape_format": "geojson",
        "units": "kilometers",
    }
    if payload.mode == "walking":
        body["costing_options"] = {"pedestrian": {"walking_speed": 6.5}}
    global _next_route_at
    with _route_lock:
        now = monotonic()
        if now < _next_route_at or not _route_slots.acquire(blocking=False):
            raise HTTPException(
                status_code=429,
                detail="Please wait a moment before trying another route.",
            )
        _next_route_at = now + 1.1
    try:
        status, result = _route_requests.request(
            settings.valhalla_route_url,
            method="POST",
            body=json.dumps(body).encode("utf-8"),
            timeout=8,
            socket_timeout=8,
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Client-Id": "skaters.fr",
            },
            response_limits={200: 2_000_000, 400: 4096},
        )
        if status == 400:
            try:
                error_code = json.loads(result).get("code")
            except (ValueError, AttributeError, RecursionError):
                error_code = None
            detail = (
                long_trip_detail
                if error_code == "DistanceExceeded"
                else "No route found for this travel mode."
            )
            raise HTTPException(status_code=422, detail=detail)
        if status != 200:
            raise HTTPException(
                status_code=503, detail="Routing is temporarily unavailable."
            )
        route = json.loads(result)["routes"][0]
        geometry = route["geometry"]
        if geometry["type"] != "LineString":
            raise ValueError("Invalid route geometry")
        coordinates = geometry["coordinates"]
        if (
            not isinstance(coordinates, list)
            or not 2 <= len(coordinates) <= _max_route_points
        ):
            raise ValueError("Invalid route point count")
        return ParkRoute(
            distance_m=route["distance"],
            duration_s=route["duration"],
            path=[(lat, lon) for lon, lat in coordinates],
        )
    except (
        OSError,
        HTTPProtocolError,
        RecursionError,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        ValidationError,
    ):
        raise HTTPException(
            status_code=503, detail="Routing is temporarily unavailable."
        ) from None
    finally:
        _route_slots.release()
