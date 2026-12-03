from fastapi import HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.admin.audit import record_security_event_async
from app.modules.auth.public import Principal, revoke_account_credentials_async
from app.modules.friends.contracts import AccountAbuseDecision, AccountAbuseReview
from app.modules.friends.public import claim_abuse_report_async, pending_abuse_reports_async
from app.modules.guardians.public import revoke_account_pairings_async
from app.modules.location.public import disconnect_deleted_account_async, notify_location_removed_async, revoke_account_shares_for_containment_async
from app.modules.meetups.public import revoke_account_spots_async
from app.modules.users.public import deactivate_reported_account_async
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def list_abuse_reports(response: Response, admin: Principal, session: AsyncSession, limit: int, before: str | None) -> list[AccountAbuseReview]:
    scope, filters = 'admin:account-abuse', (limit,)
    before_id = decode_page_id(before, admin.id, scope, filters)
    rows = await pending_abuse_reports_async(session, limit + 1, before_id)
    if len(rows) > limit:
        response.headers['X-Skaters-Next-Before'] = encode_page_cursor(admin.id, scope, filters, (rows[limit - 1].id,))
    response.headers['Cache-Control'] = 'no-store'
    return rows[:limit]


async def resolve_abuse_report(request: Request, report_id: int, decision: AccountAbuseDecision, session: AsyncSession) -> Response:
    target_id, identity = await claim_abuse_report_async(session, report_id)
    viewers: set[int] = set()
    if decision.action == 'contain':
        if target_id == request.state.authenticated_user_id or not await deactivate_reported_account_async(session, target_id, identity):
            raise HTTPException(status_code=409, detail='Reported account cannot be contained')
        await revoke_account_credentials_async(session, target_id)
        await revoke_account_pairings_async(session, target_id)
        viewers = await revoke_account_shares_for_containment_async(session, target_id)
        await revoke_account_spots_async(session, target_id)
    await record_security_event_async(session, request, 'account_contained' if decision.action == 'contain' else 'account_report_dismissed', actor_id=request.state.authenticated_user_id, target_id=target_id)
    await session.commit()
    if decision.action == 'contain':
        for viewer in viewers:
            await notify_location_removed_async(viewer, target_id)
        await disconnect_deleted_account_async(target_id)
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})
