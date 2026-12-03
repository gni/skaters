from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

import app.shared.contracts as shared_contracts


@dataclass(frozen=True, slots=True)
class PairingSnapshot:
    skater_id: int
    guardian_id: int | None
    confirmed: bool
    invite_digest: str | None = field(repr=False)
    expires_at: datetime | None
    active_account_id: int | None
    username: str | None
    timestamp: datetime | None
    park_name: str | None


class CodeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=24, max_length=24, pattern=r"^[A-Za-z0-9_-]{24}$")


class ConfirmInput(CodeInput):
    username: shared_contracts.Handle


class CheckInInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    check_in_id: int = Field(strict=True, gt=0, le=2**63 - 1)
    guardian_id: int = Field(strict=True, gt=0, le=2**63 - 1)


class Invitation(BaseModel):
    code: str
    expires_at: datetime


class SharedCheckIn(BaseModel):
    park_name: str
    checked_in_at: datetime


class Pairing(BaseModel):
    skater_id: int
    status: Literal["invited", "pending", "linked"]
    username: str | None = None
    request_id: str | None = None
    guardian_id: int | None = None
    expires_at: datetime | None = None
    check_in: SharedCheckIn | None = None
