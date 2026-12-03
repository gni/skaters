from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID

from pydantic import (
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.modules.skateparks.models import SkateparkStatus
from app.shared.contracts import ApiModel, CountryCode, Latitude, Longitude, ParkName, clean_name


class CheckInCreate(ApiModel):
    latitude: Latitude = Field(strict=True)
    longitude: Longitude = Field(strict=True)
    accuracy: float = Field(strict=True, gt=0, allow_inf_nan=False)
    model_config = ConfigDict(extra="forbid")


class SkateparkCreate(ApiModel):
    name: ParkName
    latitude: Latitude = Field(strict=True)
    longitude: Longitude = Field(strict=True)
    country_code: CountryCode | None = None
    website_url: str = Field(default="", max_length=256, exclude=True, repr=False)
    model_config = ConfigDict(extra="forbid")

    @field_validator("name")
    @classmethod
    def reject_blank_name(cls, value):
        if not value:
            raise ValueError("Enter a park name")
        return value


class ParkApprovalMetadata(ApiModel):
    name: ParkName
    country_code: CountryCode | None
    latitude: Latitude = Field(strict=True)
    longitude: Longitude = Field(strict=True)
    model_config = ConfigDict(extra="forbid")

    @field_validator("name")
    @classmethod
    def reject_blank_name(cls, value):
        if not value:
            raise ValueError("Enter a park name")
        return value


class SkateparkStatusUpdate(ApiModel):
    status: Literal['verified']
    metadata: ParkApprovalMetadata | None = None
    model_config = ConfigDict(extra="forbid")


class RegionalParkCluster(ApiModel):
    id: str
    latitude: Latitude
    longitude: Longitude
    count: int = Field(gt=0)


class OfficialParkAttributes(ApiModel):
    source: Literal['data-es'] = 'data-es'
    source_updated_on: date | None = None
    lighting: bool | None = None
    environment: Literal['indoor', 'outdoor', 'covered-outdoor', 'retractable'] | None = None
    ground_material: Literal['concrete', 'asphalt', 'wood', 'metal', 'synthetic', 'natural', 'parquet', 'stabilized', 'other'] | None = None
    surface_m2: float | None = Field(default=None, gt=0, le=100000, allow_inf_nan=False)
    length_m: float | None = Field(default=None, gt=0, le=1000, allow_inf_nan=False)
    width_m: float | None = Field(default=None, gt=0, le=1000, allow_inf_nan=False)
    open_access: bool | None = None
    toilets: bool | None = None
    showers: bool | None = None
    accessible_play_area: bool | None = None
    public_transport: bool | None = None
    installation_out_of_service: bool | None = None
    opened_year: int | None = Field(default=None, ge=1800, le=2100)
    renovated_year: int | None = Field(default=None, ge=1800, le=2100)
    model_config = ConfigDict(extra='forbid')


ListingState = Literal['active', 'closed', 'duplicate']
CorrectionCategory = Literal['closed_or_demolished', 'wrong_location', 'wrong_name', 'duplicate']


class Skatepark(ApiModel):
    id: int
    name: str
    latitude: float
    longitude: float
    status: SkateparkStatus
    country_code: str | None
    data_es_id: str | None = None
    official_attributes: OfficialParkAttributes | None = None
    listing_state: ListingState = 'active'
    model_config = ConfigDict(from_attributes=True)


class ParkCorrectionCreate(ApiModel):
    category: CorrectionCategory
    note: str | None = Field(default=None, strict=True, max_length=500, repr=False)
    suggested_name: ParkName | None = None
    suggested_latitude: Latitude | None = Field(default=None, strict=True)
    suggested_longitude: Longitude | None = Field(default=None, strict=True)
    model_config = ConfigDict(extra='forbid')

    @field_validator('note')
    @classmethod
    def normalize_note(cls, value: str | None) -> str | None:
        if value is None:
            return None
        # Permit ordinary multiline notes while retaining the existing control-character checks.
        return clean_name(value.replace('\r\n', ' ').replace('\r', ' ').replace('\n', ' ')) or None

    @model_validator(mode='after')
    def validate_suggestions(self):
        if self.suggested_name is not None and (not self.suggested_name or self.category != 'wrong_name'):
            raise ValueError('Name suggestions require a wrong-name report')
        if (self.suggested_latitude is None) != (self.suggested_longitude is None):
            raise ValueError('Provide both suggested coordinates')
        if self.suggested_latitude is not None and self.category != 'wrong_location':
            raise ValueError('Coordinate suggestions require a wrong-location report')
        return self


class ParkCorrectionSnapshot(ApiModel):
    name: str
    country_code: str | None
    latitude: Latitude
    longitude: Longitude
    listing_state: ListingState
    model_config = ConfigDict(from_attributes=True)


class ParkCorrectionReview(ParkCorrectionCreate):
    id: int
    park: Skatepark
    reported_snapshot: ParkCorrectionSnapshot
    stale: bool
    created_at: datetime
    expires_at: datetime


class ParkCorrectionDecision(ApiModel):
    action: Literal['apply', 'dismiss']
    name: ParkName | None = None
    latitude: Latitude | None = Field(default=None, strict=True)
    longitude: Longitude | None = Field(default=None, strict=True)
    listing_state: ListingState | None = None
    model_config = ConfigDict(extra='forbid')

    @model_validator(mode='after')
    def validate_decision(self):
        if self.name is not None and not self.name:
            raise ValueError('Enter a park name')
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError('Provide both corrected coordinates')
        changes = sum((self.name is not None, self.latitude is not None, self.listing_state is not None))
        if changes != (1 if self.action == 'apply' else 0):
            raise ValueError('Apply exactly one correction or dismiss without changes')
        return self


ConditionCategory = Literal['surface', 'attendance', 'equipment', 'access']
ConditionObservation = Literal['dry', 'damp', 'wet', 'quiet', 'moderate', 'busy', 'no-visible-damage', 'damaged', 'open', 'closed']


class ParkConditionCreate(ApiModel):
    surface: Literal['dry', 'damp', 'wet'] | None = None
    attendance: Literal['quiet', 'moderate', 'busy'] | None = None
    equipment: Literal['no-visible-damage', 'damaged'] | None = None
    access: Literal['open', 'closed'] | None = None
    model_config = ConfigDict(extra='forbid')


class ParkConditionSummary(ApiModel):
    category: ConditionCategory
    observation: ConditionObservation
    report_count: int = Field(ge=1)
    observed_at: datetime
    next_expiry_at: datetime


class ParkConditions(ApiModel):
    park_id: int
    conditions: list[ParkConditionSummary]


class CheckIn(ApiModel):
    id: int
    stable_id: UUID
    skatepark_id: int
    timestamp: datetime
    model_config = ConfigDict(from_attributes=True)

    @field_validator('timestamp')
    @classmethod
    def timestamp_utc(cls, value: datetime) -> datetime:
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class CheckInPage(ApiModel):
    items: list[CheckIn]
    next_before: str | None = None


class LogbookEntry(ApiModel):
    park: Skatepark
    first_visit: datetime
    last_visit: datetime
    total_visits: int
    model_config = ConfigDict(from_attributes=True)


class ParkActivity(ApiModel):
    visit_counts: dict[int, int]
    favorite_ids: list[int]
