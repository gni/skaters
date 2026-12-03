from datetime import datetime
from typing import Annotated

from fastapi import Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.integrations.routing import ParkRouteRequest
from app.modules.auth.public import Principal, get_async_principal
from app.modules.friends.public import are_accepted_friends_async
from app.modules.meetups import models
from app.modules.users.public import AccountSnapshot, get_account_async, get_account_uuids_async

CurrentUser = Annotated[Principal, Depends(get_async_principal)]


Spot = models.MeetupSpot


class SpotPosition(BaseModel, extra="forbid"):
    latitude: shared_contracts.Latitude
    longitude: shared_contracts.Longitude


class SpotProposal(SpotPosition):
    accept_pin_expires_at: shared_contracts.InputDatetime | None = None


class VisibleSpot(SpotPosition):
    owner_id: int
    expires_at: datetime
    skatepark_id: int | None = None
    skatepark_name: str | None = None


class ActiveSpot(VisibleSpot):
    friend_id: int
    friend_username: str | None


class MeetupRouteRequest(ParkRouteRequest):
    pin_expires_at: shared_contracts.InputDatetime


async def require_friend(current_user: Principal, friend_id: int, session: AsyncSession) -> AccountSnapshot:
    owner = await get_account_async(session, current_user.id)
    identities = await get_account_uuids_async(session, {current_user.id})
    if (current_user.is_youth or current_user.id == friend_id or owner is None
            or not owner.is_active or owner.is_youth
            or identities.get(current_user.id) != current_user.stable_id):
        raise HTTPException(
            status_code=403, detail="Meetup pins require two eligible accounts."
        )
    accepted = await are_accepted_friends_async(session, current_user.id, friend_id)
    friend = await get_account_async(session, friend_id) if accepted else None
    if not friend or not friend.is_active or friend.is_youth:
        raise HTTPException(
            status_code=403,
            detail="Meetup pins are only available with eligible accepted friends.",
        )
    return friend
