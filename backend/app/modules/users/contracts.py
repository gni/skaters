from typing import Any, Literal

from pydantic import (
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
)

from app.shared.contracts import (
    ApiModel,
    CountryCode,
    Handle,
    InputEmail,
    NulFreeText,
    clean_name,
)


class PersonalDataExport(ApiModel):
    schema_version: Literal[1]
    exported_at: str
    account: dict[str, Any]
    profile: dict[str, Any]
    check_ins: list[dict[str, Any]]
    logbook_visits: list[dict[str, Any]]
    favorite_parks: list[dict[str, Any]]
    rides: list[dict[str, Any]]
    deleted_ride_keys: list[dict[str, Any]] = Field(default_factory=list)
    park_submissions: list[dict[str, Any]]
    condition_reports: list[dict[str, Any]]
    park_correction_reports: list[dict[str, Any]] = Field(default_factory=list)
    friendships: list[dict[str, Any]]
    outgoing_blocks: list[dict[str, Any]]
    outgoing_abuse_reports: list[dict[str, Any]] = Field(default_factory=list)
    guardian_pairings: list[dict[str, Any]]
    location_shares: list[dict[str, Any]]
    meetup_pins: list[dict[str, Any]]


class DeleteAccountInput(ApiModel):
    model_config = ConfigDict(extra="forbid")
    confirm: StrictBool

    @field_validator("confirm")
    @classmethod
    def require_confirmation(cls, value: bool) -> bool:
        if not value:
            raise ValueError("Explicit account deletion confirmation is required")
        return value


class ProfileBase(ApiModel):
    username: str | None = None
    full_name: str | None = None
    marker_emoji: str | None = Field(None, max_length=2)


class ProfileUpdate(ApiModel):
    username: Handle | None = None
    full_name: str | None = Field(None, max_length=100)
    marker_emoji: NulFreeText | None = Field(None, max_length=2)
    country_code: CountryCode | None = None
    model_config = ConfigDict(extra="forbid")

    @field_validator("username")
    @classmethod
    def keep_username(cls, value):
        if value is None:
            raise ValueError("Username cannot be removed")
        return value

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, value):
        return (clean_name(value) or None) if value is not None else None


class UserBase(ApiModel):
    email: InputEmail


class Profile(ProfileBase):
    country_code: str | None = None
    skate_cred: int
    level: int
    model_config = ConfigDict(from_attributes=True)


class User(UserBase):
    id: int
    is_active: bool
    is_superuser: bool
    is_youth: bool
    profile: Profile
    model_config = ConfigDict(from_attributes=True)


class PublicProfile(ApiModel):
    username: str | None
    marker_emoji: str | None
    skate_cred: int
    model_config = ConfigDict(from_attributes=True)


class UserPublic(ApiModel):
    id: int
    profile: PublicProfile
    model_config = ConfigDict(from_attributes=True)
