from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.location.revisions import current_revision_async
from app.modules.location.support import require_location_friend


async def get_location_revision(
    friend_id: shared_contracts.DatabaseID, current_user: Principal, session: AsyncSession
):
    await require_location_friend(friend_id, current_user, session)
    return shared_contracts.ShareRevisionResponse(
        revision=await current_revision_async(session, current_user.id, friend_id, "location")
    )
