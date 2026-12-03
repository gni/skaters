import logging
from typing import Annotated

from fastapi import Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.auth.public as security
from app.integrations.location_authorization import get_authorized_viewers_async
from app.modules.auth.public import Principal, get_async_principal, get_session_principal_async
from app.modules.friends.public import are_accepted_friends_async
from app.modules.users.public import get_account_async, get_account_uuids_async
from app.shared.db.async_session import AsyncSessionLocal

__all__ = ["get_authorized_viewers_async"]

logger = logging.getLogger(__name__)

CurrentUser = Annotated[Principal, Depends(get_async_principal)]

SESSION_CHECK_SECONDS = 15
MAX_SOCKET_MESSAGES_PER_SECOND = 20


async def require_location_friend(
    friend_id: int, current_user: Principal, session: AsyncSession
) -> None:
    # The caller holds the pair lock. Re-read account eligibility rather than
    # relying only on the principal obtained before concurrent moderation.
    owner = await get_account_async(session, current_user.id)
    identities = await get_account_uuids_async(session, {current_user.id})
    if (not owner or not owner.is_active or owner.is_youth or current_user.is_youth
            or identities.get(current_user.id) != current_user.stable_id):
        raise HTTPException(
            status_code=403, detail="Live location is unavailable for younger accounts"
        )
    accepted = await are_accepted_friends_async(session, current_user.id, friend_id)
    friend = await get_account_async(session, friend_id) if accepted else None
    if not friend or not friend.is_active or friend.is_youth:
        raise HTTPException(
            status_code=403, detail="You are not friends with this user."
        )


async def session_is_active(identity: security.SessionIdentity) -> bool:
    async with AsyncSessionLocal() as session:
        user = await get_session_principal_async(identity, session)
        return user is not None and not user.is_youth
