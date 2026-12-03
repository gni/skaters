from uuid import uuid4

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.modules.admin.models import SecurityAuditEvent


def _security_event_statement(
    request: Request, action: str, *, actor_id: int | None, target_id: int | None
):
    event_id = uuid4().hex
    return SecurityAuditEvent.__table__.insert().inline().values(
        id=event_id,
        action=action,
        request_id=getattr(request.state, "request_id", event_id),
        actor_id=actor_id,
        target_id=target_id,
    )


def record_security_event(
    session: Session,
    request: Request,
    action: str,
    *,
    actor_id: int | None = None,
    target_id: int | None = None,
) -> None:
    session.execute(_security_event_statement(
        request, action, actor_id=actor_id, target_id=target_id
    ))


async def record_security_event_async(
    session: AsyncSession,
    request: Request,
    action: str,
    *,
    actor_id: int | None = None,
    target_id: int | None = None,
) -> None:
    await session.execute(_security_event_statement(
        request, action, actor_id=actor_id, target_id=target_id
    ))
