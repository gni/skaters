"""Bounded, transient internal location events. Never expose these envelopes to clients."""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, model_validator

MAX_EVENT_BYTES = 65536
MAX_RECIPIENTS = 256
MAX_EVENT_AGE = timedelta(seconds=15)
MAX_CLOCK_SKEW = timedelta(seconds=5)

AccountId = Annotated[int, Field(strict=True, gt=0, le=2147483647)]
SessionId = Annotated[str, Field(strict=True, min_length=64, max_length=64, pattern=r'^[0-9a-f]{64}$')]
Revision = Annotated[str, Field(strict=True, pattern=r'^[0-9a-f]{32}$')]


class Recipient(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    user_id: AccountId
    session_id: SessionId
    revision: Revision


class LocationEvent(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    kind: Literal['location'] = 'location'
    event_id: Revision
    sharer_id: AccountId
    sharer_session_id: SessionId
    timestamp: AwareDatetime
    latitude: Annotated[float, Field(strict=True, ge=-90, le=90, allow_inf_nan=False)]
    longitude: Annotated[float, Field(strict=True, ge=-180, le=180, allow_inf_nan=False)]
    recipients: tuple[Recipient, ...] = Field(min_length=1, max_length=MAX_RECIPIENTS)

    @model_validator(mode='after')
    def unique_recipients(self):
        identities = {(recipient.user_id, recipient.session_id) for recipient in self.recipients}
        if len(identities) != len(self.recipients) or any(recipient.user_id == self.sharer_id for recipient in self.recipients):
            raise ValueError('Invalid event recipients')
        return self


class RemovalEvent(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    kind: Literal['removed'] = 'removed'
    event_id: Revision
    sharer_id: AccountId
    viewer_id: AccountId
    timestamp: AwareDatetime


class DisconnectEvent(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    kind: Literal['disconnect'] = 'disconnect'
    event_id: Revision
    user_id: AccountId
    timestamp: AwareDatetime


FanoutEvent = Annotated[LocationEvent | RemovalEvent | DisconnectEvent, Field(discriminator='kind')]
_adapter = TypeAdapter(FanoutEvent)


def decode_event(data: bytes, now: datetime | None = None) -> FanoutEvent | None:
    if not isinstance(data, bytes) or not 0 < len(data) <= MAX_EVENT_BYTES:
        return None
    try:
        event = _adapter.validate_json(data)
    except (ValidationError, ValueError):
        return None
    current = now or datetime.now(UTC)
    # A delayed coordinate event is never replayed. A delayed control event is
    # treated as a loss of continuity by the subscriber, which clears sockets.
    if not current - MAX_EVENT_AGE <= event.timestamp <= current + MAX_CLOCK_SKEW:
        return None
    return event
