from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.friends import async_repo as repo
from app.modules.location.public import (
    advance_revision_async,
    notify_location_removed_async,
    revoke_between_async as revoke_location_between,
)
from app.modules.meetups.public import revoke_between_async as revoke_meetups_between
from app.modules.users.public import get_account_async


async def block_account(
    user_id: shared_contracts.DatabaseID, current_user: Principal, session: AsyncSession
) -> None:
    repository = repo.AsyncFriendshipRepository(session)
    if current_user.is_youth:
        raise HTTPException(
            status_code=403, detail="Younger accounts use private guardian pairing"
        )
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot block your own account")
    await repository.lock_pair(current_user.id, user_id)
    target = await get_account_async(session, user_id)
    if target is None or not target.is_active or target.is_youth:
        raise HTTPException(status_code=404, detail="User not found")

    own_pair = (current_user.id, user_id)
    pairs = [own_pair, (user_id, current_user.id)]
    if not await repo.has_block(session, own_pair):
        if await repository.find(current_user.id, user_id) is None:
            raise HTTPException(status_code=404, detail="User not found")
        await repo.add_block(session, current_user.id, user_id)
    await repo.delete_friendships(session, pairs)
    await revoke_location_between(session, current_user.id, user_id)
    await revoke_meetups_between(session, current_user.id, user_id)
    for owner_id, recipient_id in pairs:
        await advance_revision_async(session, owner_id, recipient_id, "location")
        await advance_revision_async(session, owner_id, recipient_id, "meetup")
    await session.commit()
    for owner_id, recipient_id in pairs:
        await notify_location_removed_async(recipient_id, owner_id)
