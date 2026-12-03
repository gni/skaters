from datetime import datetime

from fastapi import HTTPException, Response
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.admin.models import SecurityAuditEvent
from app.modules.auth.public import Principal
from app.shared.contracts import ApiModel
from app.shared.http.pagination import decode_page_cursor, encode_page_cursor, invalid_page_cursor
from app.shared.time import as_utc


class AuditEventSummary(ApiModel):
    id: str
    occurred_at: datetime
    action: str


# Never return arbitrary request data, account identifiers or request IDs.
_VISIBLE_ACTIONS = (
    'account_contained', 'account_report_dismissed', 'account_deleted',
    'park_status_changed', 'park_approved_with_edits', 'park_submission_rejected',
    'park_correction_applied', 'park_correction_dismissed', 'reauthentication_succeeded',
)


async def list_audit_events(response: Response, admin: Principal, session: AsyncSession, limit: int, before: str | None) -> list[AuditEventSummary]:
    scope, filters = 'admin:audit-events', (limit,)
    event = SecurityAuditEvent
    statement = select(event.id, event.occurred_at, event.action).where(event.action.in_(_VISIBLE_ACTIONS))
    if before is not None:
        position = decode_page_cursor(before, admin.id, scope, filters)
        if len(position) != 2 or not isinstance(position[0], str) or not isinstance(position[1], str):
            raise invalid_page_cursor()
        stamp, identifier = position
        if len(identifier) != 32 or any(char not in '0123456789abcdef' for char in identifier):
            raise invalid_page_cursor()
        try:
            cutoff = datetime.fromisoformat(stamp)
            if cutoff.tzinfo is None:
                raise ValueError('Missing timezone')
        except ValueError:
            raise invalid_page_cursor() from None
        statement = statement.where(or_(event.occurred_at < cutoff, and_(event.occurred_at == cutoff, event.id < identifier)))
    rows = (await session.execute(statement.order_by(event.occurred_at.desc(), event.id.desc()).limit(limit + 1))).all()
    if len(rows) > limit:
        last = rows[limit - 1]
        response.headers['X-Skaters-Next-Before'] = encode_page_cursor(admin.id, scope, filters, (as_utc(last.occurred_at).isoformat(), last.id))
    response.headers['Cache-Control'] = 'no-store'
    return [AuditEventSummary(id=row.id, occurred_at=as_utc(row.occurred_at), action=row.action) for row in rows[:limit]]
