from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    ConfigDict,
    Field,
)

from app.modules.users.contracts import UserBase
from app.shared.contracts import ApiModel, CountryCode, Handle


@dataclass(frozen=True, slots=True)
class SessionProfileSnapshot:
    username: str | None
    full_name: str | None = field(repr=False)
    country_code: str | None
    marker_emoji: str | None
    skate_cred: int | None
    level: int | None


@dataclass(frozen=True, slots=True)
class SessionAccountSnapshot:
    id: int
    stable_id: UUID
    email: str = field(repr=False)
    is_active: bool
    is_superuser: bool
    is_youth: bool
    profile: SessionProfileSnapshot | None = field(repr=False)
    email_verified_at: datetime | None


def require_utf8_password(value: str) -> str:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Password must be valid Unicode") from None
    return value


UTF8Password = Annotated[str, AfterValidator(require_utf8_password)]


class UserLogin(UserBase):
    model_config = ConfigDict(extra="forbid")

    password: UTF8Password = Field(min_length=8, max_length=256, repr=False)


class AdminLogin(UserLogin):
    authenticator_code: str = Field(strict=True, min_length=6, max_length=6, pattern=r"^[0-9]{6}$", repr=False)


class PasswordResetRequest(UserBase):
    model_config = ConfigDict(extra="forbid")


class PasswordResetConfirm(ApiModel):
    token: str = Field(min_length=43, max_length=43, strict=True)
    new_password: UTF8Password = Field(min_length=15, max_length=256, strict=True)
    model_config = ConfigDict(extra="forbid")


class EmailChangeRequest(UserBase):
    model_config = ConfigDict(extra="forbid")


class EmailChangeConfirm(ApiModel):
    token: str = Field(strict=True, min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)
    model_config = ConfigDict(extra="forbid")


class EmailChangeStatus(ApiModel):
    delivery_available: bool


class EmailVerificationConfirm(ApiModel):
    token: str = Field(min_length=43, max_length=43, strict=True)
    model_config = ConfigDict(extra="forbid")


class Reauthenticate(ApiModel):
    password: UTF8Password = Field(min_length=8, max_length=256, strict=True, repr=False)
    authenticator_code: str | None = Field(
        None, strict=True, min_length=6, max_length=6, pattern=r"^[0-9]{6}$", repr=False
    )
    model_config = ConfigDict(extra="forbid")


class PasswordChange(ApiModel):
    current_password: UTF8Password = Field(min_length=8, max_length=256, strict=True)
    new_password: UTF8Password = Field(min_length=15, max_length=256, strict=True)
    model_config = ConfigDict(extra="forbid")


class UserCreate(UserBase):
    password: UTF8Password = Field(min_length=15, max_length=256)
    username: Handle | None = None
    country_code: CountryCode | None = None
    is_youth: bool = Field(strict=True)
    model_config = ConfigDict(extra="forbid")


# Keep synchronized with the public terms document and frontend TERMS_VERSION.
class PublicRegistration(UserCreate):
    accepted_terms_version: Literal['1']


class Token(ApiModel):
    access_token: str
    token_type: str


class TokenData(ApiModel):
    email: str | None = None
