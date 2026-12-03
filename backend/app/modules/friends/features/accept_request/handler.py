from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.friends.contracts as friends_contracts
import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.friends import models
from app.modules.friends import async_repo as repo
from app.modules.users.public import get_account_async, get_account_uuids_async, get_public_profiles_async


async def accept_friend_request(
    request_id: shared_contracts.DatabaseID, current_user: Principal, session: AsyncSession
) -> friends_contracts.Friendship:
    repository = repo.AsyncFriendshipRepository(session)
    friendship = await repository.get_request(request_id, current_user.id)
    if not friendship or current_user.is_youth:
        raise HTTPException(
            status_code=404, detail="Friend request not found or not addressed to you"
        )
    requester_id = friendship.requester_id
    await repository.lock_pair(current_user.id, requester_id)
    blocked = await repo.has_block_between(session, [(current_user.id, requester_id), (requester_id, current_user.id)])
    requester = await get_account_async(session, requester_id)
    recipient = await get_account_async(session, current_user.id)
    identities = await get_account_uuids_async(session, {current_user.id, requester_id})
    if (
        recipient is None
        or not recipient.is_active
        or recipient.is_youth
        or identities.get(current_user.id) != current_user.stable_id
        or identities.get(requester_id) != friendship.requester_uuid
        or blocked
        or requester is None
        or requester.is_youth
        or not requester.is_active
    ):
        raise HTTPException(
            status_code=404, detail="Friend request not found or not addressed to you"
        )
    if not await repository.accept_request(request_id, current_user.id):
        raise HTTPException(
            status_code=404, detail="Friend request is no longer pending"
        )
    profiles = await get_public_profiles_async(session, {requester_id})
    profile = profiles.get(requester_id)
    if profile is None:
        raise HTTPException(
            status_code=404, detail="Friend request not found or not addressed to you"
        )
    result = friends_contracts.Friendship(
        id=friendship.id,
        friend=profile,
        status=models.FriendshipStatus.accepted,
    )
    await session.commit()
    return result
