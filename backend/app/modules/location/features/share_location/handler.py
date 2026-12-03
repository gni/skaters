from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.friends.public import lock_pair_async
from app.modules.location import async_repo as repo
from app.modules.location.revisions import (
    advance_revision_async,
    require_revision_async,
)
from app.modules.location.support import require_location_friend


async def share_location_with_friend(
    friend_id: shared_contracts.DatabaseID,
    current_user: Principal,
    session: AsyncSession,
    revision: str | None = None,
):
    repository = repo.AsyncLocationRepository(session)
    await lock_pair_async(session, current_user.id, friend_id)
    await require_location_friend(friend_id, current_user, session)
    await require_revision_async(session, current_user.id, friend_id, "location", revision)
    now = datetime.now(UTC)
    share = await repo.find_share(session, current_user.id, friend_id)
    if share is None:
        share = await repository.create_share(
            sharer_id=current_user.id, viewer_id=friend_id
        )

    # Every explicit share request renews the one-hour access window.
    share.expires_at = now + timedelta(hours=1)
    result = await repository.describe_share(share)
    await advance_revision_async(session, current_user.id, friend_id, "location")
    await session.commit()
    return result
