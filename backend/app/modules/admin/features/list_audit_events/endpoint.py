from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from app.modules.admin.features.list_audit_events.handler import AuditEventSummary, list_audit_events
from app.modules.auth.public import Principal, get_async_admin_principal
from app.shared.db.async_dependencies import AsyncRequestSession

router = APIRouter()


@router.get('/audit-events', response_model=list[AuditEventSummary])
async def get_audit_events(response: Response, admin: Annotated[Principal, Depends(get_async_admin_principal)], session: AsyncRequestSession, limit: Annotated[int, Query(ge=1, le=100)] = 50, before: Annotated[str | None, Query(min_length=1, max_length=386)] = None):
    return await list_audit_events(response, admin, session, limit, before)
