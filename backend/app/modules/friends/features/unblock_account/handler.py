from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.friends import async_repo as repo


async def unblock_account(
    user_id: shared_contracts.DatabaseID, current_user: Principal, session: AsyncSession
) -> None:
    await repo.AsyncFriendshipRepository(session).lock_pair(current_user.id, user_id)
    await repo.remove_block(session, current_user.id, user_id)
    await session.commit()
