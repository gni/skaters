
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.friends.public import lock_pair_async
from app.modules.location.public import (
    invalidate_revision_async,
)
from app.modules.meetups import repo
from app.modules.meetups.support import CurrentUser


async def remove_spot(friend_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncSession):
    await lock_pair_async(session, current_user.id, friend_id)
    await repo.remove_spot(session, current_user.id, friend_id)
    await invalidate_revision_async(session, current_user.id, friend_id, "meetup")
    await session.commit()
