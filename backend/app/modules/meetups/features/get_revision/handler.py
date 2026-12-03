
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.location.public import (
    current_revision_async,
)
from app.modules.meetups.support import CurrentUser, require_friend


async def get_meetup_revision(
    friend_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncSession
):
    await require_friend(current_user, friend_id, session)
    return shared_contracts.ShareRevisionResponse(
        revision=await current_revision_async(session, current_user.id, friend_id, "meetup")
    )
