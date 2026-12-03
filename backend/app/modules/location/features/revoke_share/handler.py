from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.friends.public import lock_pair_async
from app.modules.location.async_repo import AsyncLocationRepository
from app.modules.location.revisions import invalidate_revision_async
from app.modules.location.websocket_manager import manager


async def revoke_location_share(
    viewer_id: shared_contracts.DatabaseID, current_user: Principal, session: AsyncSession
):
    await lock_pair_async(session, current_user.id, viewer_id)
    await AsyncLocationRepository(session).revoke_share(
        sharer_id=current_user.id, viewer_id=viewer_id
    )
    await invalidate_revision_async(session, current_user.id, viewer_id, "location")
    await session.commit()
    await manager.notify_location_removed_async(viewer_id, current_user.id)
    return {"message": "Location sharing revoked"}
