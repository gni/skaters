"""Atomic challenge-delivery eligibility during persistence migration."""

from datetime import datetime

from sqlalchemy import Table, select
from sqlalchemy.orm import Session

from app.modules.users.models import User
from app.modules.auth.models import AuthSession


def challenge_delivery_authorized(
    session: Session,
    jobs: Table,
    *,
    digest: str,
    recipient: str,
    now: datetime,
    require_unverified: bool = False,
    attempts: int | None = None,
    email_change: bool = False,
) -> bool:
    """Check challenge and account eligibility using a single SQL snapshot."""
    users = User.__table__
    conditions = [
        jobs.c.token_digest == digest,
        jobs.c.expires_at > now,
        users.c.is_active.is_(True),
        jobs.c.email == recipient,
    ]
    if email_change:
        sessions = AuthSession.__table__
        conditions.extend([
            users.c.email == jobs.c.original_email,
            users.c.is_superuser.is_(False),
            select(sessions.c.id).where(
                sessions.c.id == jobs.c.session_id,
                sessions.c.user_id == jobs.c.user_id,
                sessions.c.user_uuid == jobs.c.user_uuid,
                sessions.c.expires_at > now,
            ).exists(),
        ])
    else:
        conditions.append(users.c.email == recipient)
    if require_unverified:
        conditions.append(users.c.email_verified_at.is_(None))
    if attempts is not None:
        conditions.append(jobs.c.delivery_attempts == attempts)
    return session.scalar(
        select(jobs.c.token_digest)
        .select_from(jobs)
        .join(users, (users.c.id == jobs.c.user_id) & (users.c.stable_id == jobs.c.user_uuid))
        .where(*conditions)
    ) is not None
