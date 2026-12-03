from datetime import datetime
from typing import Literal

from pydantic import ConfigDict, Field, field_validator

from app.modules.friends.models import FriendshipStatus
from app.modules.users.contracts import UserPublic
from app.shared.contracts import ApiModel, Handle, clean_name


class FriendRequest(ApiModel):
    username: Handle
    model_config = ConfigDict(extra="forbid")


class Friendship(ApiModel):
    id: int
    friend: UserPublic
    status: FriendshipStatus
    model_config = ConfigDict(from_attributes=True)


class FriendsResponse(ApiModel):
    accepted: list[Friendship]
    pending_incoming: list[Friendship]
    pending_outgoing: list[Friendship]


AbuseCategory = Literal['abusive_username', 'friend_request_spam']


class AccountAbuseReportCreate(ApiModel):
    category: AbuseCategory
    note: str | None = Field(default=None, strict=True, max_length=500, repr=False)
    model_config = ConfigDict(extra='forbid')

    @field_validator('note')
    @classmethod
    def normalize_note(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return clean_name(value.replace('\r\n', ' ').replace('\r', ' ').replace('\n', ' ')) or None


class AccountAbuseReview(AccountAbuseReportCreate):
    id: int
    target_id: int
    reported_username: str | None
    current_username: str | None
    target_active: bool
    created_at: datetime


class AccountAbuseDecision(ApiModel):
    action: Literal['dismiss', 'contain']
    model_config = ConfigDict(extra='forbid')
