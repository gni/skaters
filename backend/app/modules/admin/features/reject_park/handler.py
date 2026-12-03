from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.admin.audit import record_security_event_async
from app.modules.skateparks.public import (
    delete_pending_park_async,
)


async def reject_pending_skatepark(
    request: Request,
    park_id: shared_contracts.DatabaseID,
    session: AsyncSession,
):
    if not await delete_pending_park_async(session, park_id):
        raise HTTPException(
            status_code=404, detail="No pending park without check-ins found"
        )
    await record_security_event_async(
        session,
        request,
        "park_submission_rejected",
        actor_id=request.state.authenticated_user_id,
        target_id=park_id,
    )
    await session.commit()
