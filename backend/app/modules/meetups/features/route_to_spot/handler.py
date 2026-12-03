from datetime import UTC, datetime
from typing import Literal

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.auth.public as security
from app.integrations.routing import ParkRoute, calculate_route, check_route_budget
from app.modules.auth.public import Principal, get_session_principal_async
from app.modules.meetups.features.route_to_spot.repo import read_pin
from app.modules.meetups.support import MeetupRouteRequest, require_friend


async def route_to_pin(
    friend_id: int,
    payload: MeetupRouteRequest,
    session_id: str,
    current_user: Principal,
    session: AsyncSession,
    pin: Literal["own", "friend"],
) -> ParkRoute:
    await require_friend(current_user, friend_id, session)
    owner_id, recipient_id = (
        (current_user.id, friend_id) if pin == "own" else (friend_id, current_user.id)
    )
    pin_before = await read_pin(session, owner_id, recipient_id, datetime.now(UTC))
    if pin_before is None:
        raise HTTPException(status_code=404, detail="This meetup pin is no longer available.")
    expires_at = pin_before.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if expires_at != payload.pin_expires_at:
        raise HTTPException(status_code=409, detail="This meetup pin changed. Request directions again.")
    peer_before = await read_pin(session, recipient_id, owner_id, datetime.now(UTC))
    if peer_before is None or (peer_before.latitude, peer_before.longitude) != (pin_before.latitude, pin_before.longitude):
        raise HTTPException(status_code=409, detail="Both participants must agree on the meetup destination before routing.")
    identity = security.SessionIdentity(current_user.id, session_id)
    await session.rollback()
    await run_in_threadpool(check_route_budget, identity.user_id)
    route = await run_in_threadpool(
        calculate_route, payload, pin_before.latitude, pin_before.longitude
    )
    active_user = await get_session_principal_async(identity, session)
    if active_user is None:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    await require_friend(active_user, friend_id, session)
    pin_after = await read_pin(session, owner_id, recipient_id, datetime.now(UTC))
    if pin_after is None:
        raise HTTPException(status_code=404, detail="This meetup pin is no longer available.")
    if pin_after != pin_before:
        raise HTTPException(status_code=409, detail="This meetup pin changed. Request directions again.")
    peer_after = await read_pin(session, recipient_id, owner_id, datetime.now(UTC))
    if peer_after != peer_before:
        raise HTTPException(status_code=409, detail="The meetup agreement changed. Review the destination again.")
    return route
