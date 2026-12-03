from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.skateparks.contracts as skateparks_contracts
import app.shared.contracts as shared_contracts
from app.modules.admin.audit import record_security_event_async
from app.modules.skateparks.public import (
    approve_pending_park_async,
)


async def update_skatepark_status(
    request: Request,
    park_id: shared_contracts.DatabaseID,
    status_update: skateparks_contracts.SkateparkStatusUpdate,
    session: AsyncSession,
):
    """Approve a pending park, optionally correcting its public metadata."""
    updated_park, changed = await approve_pending_park_async(session, park_id, status_update.metadata)
    await record_security_event_async(
        session,
        request,
        "park_approved_with_edits" if changed else "park_status_changed",
        actor_id=request.state.authenticated_user_id,
        target_id=park_id,
    )
    await session.commit()
    return updated_park
