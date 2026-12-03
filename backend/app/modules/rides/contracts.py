from datetime import datetime

from pydantic import (
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.modules.rides.validation import MAX_RIDE_POINTS, validate_ride_points
from app.shared.contracts import (
    ApiModel,
    InputDatetime,
    InputUUID,
    Latitude,
    Longitude,
    NulFreeText,
)
from app.shared.time import as_utc


class FreeRideCreate(ApiModel):
    model_config = ConfigDict(extra="forbid")

    client_ride_id: InputUUID | None = None
    title: NulFreeText | None = Field(default=None, max_length=200)
    start_time: InputDatetime
    end_time: InputDatetime
    path_data: list[tuple[Latitude, Longitude, int]] = Field(
        min_length=2, max_length=MAX_RIDE_POINTS
    )

    @model_validator(mode="after")
    def validate_time_range(self) -> "FreeRideCreate":
        if self.end_time <= self.start_time:
            raise ValueError("Ride end time must be after its start time.")
        # The persisted duration_seconds column is a PostgreSQL INTEGER.
        if (self.end_time - self.start_time).total_seconds() >= 2**31:
            raise ValueError("Ride duration exceeds the supported range.")
        validate_ride_points(self.path_data, self.start_time, self.end_time)
        return self


class FreeRideUpdate(ApiModel):
    model_config = ConfigDict(extra='forbid')

    title: NulFreeText | None = Field(max_length=200)

    @field_validator('title')
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in value):
            raise ValueError('Title cannot contain control characters')
        return value.strip() or None


class FreeRideSummary(ApiModel):
    id: int
    user_id: int
    title: str | None = None
    start_time: datetime
    end_time: datetime
    duration_seconds: int
    distance_meters: float
    average_speed_kmh: float
    model_config = ConfigDict(from_attributes=True)

    @field_validator("start_time", "end_time")
    @classmethod
    def normalize_ride_timestamp(cls, value: datetime) -> datetime:
        return as_utc(value)


class FreeRide(FreeRideSummary):
    path_data: list[tuple[float, float, int]]


class SavedFreeRide(FreeRide):
    # The upload acknowledgement includes the immutable retry identity so
    # native clients can distinguish a renamed ride from an unrelated ride.
    client_ride_id: str | None = None


class FreeRidePage(ApiModel):
    items: list[FreeRideSummary]
    next_before: str | None
