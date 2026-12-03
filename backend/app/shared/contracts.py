from datetime import UTC, datetime
from typing import Annotated
from unicodedata import category, normalize
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    EmailStr,
    Field,
    StringConstraints,
)

from app.shared.countries import normalize_country


class ApiModel(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)


def clean_name(value: str) -> str:
    if any(
        category(char) in {"Cc", "Cs", "Zl", "Zp"}
        or (category(char) == "Cf" and char not in "\u200c\u200d")
        for char in value
    ):
        raise ValueError("Names cannot contain control characters")
    return " ".join(normalize("NFC", value).split())


Handle = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=3, max_length=24, pattern=r"^[A-Za-z0-9_]+$"
    ),
    AfterValidator(str.lower),
]


CountryCode = Annotated[str, Field(max_length=16), AfterValidator(normalize_country)]


def limit_input_text(max_length: int):
    def validate(value: object) -> object:
        if isinstance(value, str) and len(value) > max_length:
            raise ValueError(f"Input must not exceed {max_length} characters")
        return value

    return BeforeValidator(validate)


InputEmail = Annotated[EmailStr, limit_input_text(2048)]


InputUUID = Annotated[UUID, limit_input_text(45)]


def normalize_input_datetime(value: datetime) -> datetime:
    try:
        return value.astimezone(UTC)
    except OverflowError:
        raise ValueError("Timestamp is outside the supported UTC range") from None


InputDatetime = Annotated[
    AwareDatetime, limit_input_text(64), AfterValidator(normalize_input_datetime)
]


ParkName = Annotated[
    str, Field(min_length=1, max_length=200), AfterValidator(clean_name)
]


DatabaseID = Annotated[int, Field(gt=0, le=2**63 - 1)]


def reject_nul(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Text must not contain NUL characters")
    return value


NulFreeText = Annotated[str, AfterValidator(reject_nul)]


Latitude = Annotated[float, Field(ge=-90, le=90, allow_inf_nan=False)]


Longitude = Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False)]


class ShareRevisionResponse(ApiModel):
    revision: str = Field(min_length=32, max_length=32, pattern=r"^[0-9a-f]{32}$")


class MessageResponse(ApiModel):
    message: str
