from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.friends import async_repo as repo


async def decline_friend_request(
    request_id: shared_contracts.DatabaseID, current_user: Principal, session: AsyncSession
) -> None:
    repository = repo.AsyncFriendshipRepository(session)
    if current_user.is_youth:
        raise HTTPException(
            status_code=404, detail="Friend request not found or not addressed to you"
        )
    pending = await repository.get_request(request_id, current_user.id)
    if pending is None:
        raise HTTPException(
            status_code=404, detail="Friend request not found or not addressed to you"
        )
    await repository.lock_pair(current_user.id, pending.requester_id)
    result = await repo.decline_pending_request(session, request_id, current_user.id)
    if not result:
        raise HTTPException(
            status_code=404, detail="Friend request not found or not addressed to you"
        )
    await session.commit()
