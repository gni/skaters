from fastapi import Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.admin.audit import record_security_event_async
from app.modules.auth.public import Principal
from app.modules.skateparks.contracts import ParkCorrectionDecision, ParkCorrectionReview
from app.modules.skateparks.public import pending_corrections, resolve_correction
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def list_corrections(response: Response, admin: Principal, session: AsyncSession, limit: int, before: str | None) -> list[ParkCorrectionReview]:
    scope, filters = 'admin:park-corrections', (limit,)
    before_id = decode_page_id(before, admin.id, scope, filters)
    rows = await pending_corrections(session, limit + 1, before_id)
    if len(rows) > limit:
        response.headers['X-Skaters-Next-Before'] = encode_page_cursor(admin.id, scope, filters, (rows[limit - 1].id,))
    response.headers['Cache-Control'] = 'no-store'
    return rows[:limit]


async def review_correction(request: Request, report_id: int, decision: ParkCorrectionDecision, session: AsyncSession) -> Response:
    park_id = await resolve_correction(session, report_id, decision)
    action = 'park_correction_applied' if decision.action == 'apply' else 'park_correction_dismissed'
    await record_security_event_async(session, request, action, actor_id=request.state.authenticated_user_id, target_id=park_id)
    await session.commit()
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})
