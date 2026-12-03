from datetime import datetime

from pydantic import (
    ConfigDict,
)

from app.modules.users.contracts import UserPublic
from app.shared.contracts import ApiModel, Latitude, Longitude


class WebSocketToken(ApiModel):
    ws_token: str


class LocationShare(ApiModel):
    id: int
    viewer: UserPublic
    expires_at: datetime
    model_config = ConfigDict(from_attributes=True)


class LiveLocationReceive(ApiModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    latitude: Latitude
    longitude: Longitude


class LiveLocationBroadcast(ApiModel):
    user_id: int
    latitude: float
    longitude: float
    timestamp: datetime
