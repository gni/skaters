"""Administrator factor management within caller-owned transactions."""

from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.auth.models import AdminMfa, AuthSession
from app.modules.users.public import (
    AdministratorIdentity,
    get_administrator_identity,
    lock_administrator_identity,
)


@dataclass(frozen=True, slots=True)
class EnrollmentSnapshot:
    account: AdministratorIdentity
    previous: str | None = field(repr=False)


def get_enrollment_snapshot(session: Session, email: str) -> EnrollmentSnapshot | None:
    account = get_administrator_identity(session, email)
    if account is None:
        return None
    factors = AdminMfa.__table__
    previous = session.scalar(select(factors.c.encrypted_secret).where(
        factors.c.user_id == account.id,
    ))
    return EnrollmentSnapshot(account, previous)


def save_enrollment(session: Session, snapshot: EnrollmentSnapshot, encrypted: str, step: int) -> bool:
    account = snapshot.account
    if not lock_administrator_identity(session, account):
        return False
    factors = AdminMfa.__table__
    sessions = AuthSession.__table__
    current = session.execute(select(factors.c.user_uuid, factors.c.encrypted_secret).where(
        factors.c.user_id == account.id,
    )).one_or_none()
    if current is None:
        if snapshot.previous is not None:
            return False
        session.execute(factors.insert().values(
            user_id=account.id, user_uuid=account.stable_id,
            encrypted_secret=encrypted, last_used_step=step,
        ))
    else:
        if current.user_uuid != account.stable_id or current.encrypted_secret != snapshot.previous:
            return False
        session.execute(factors.update().where(
            factors.c.user_id == account.id,
            factors.c.user_uuid == account.stable_id,
        ).values(encrypted_secret=encrypted, last_used_step=step))
    session.execute(sessions.delete().where(sessions.c.user_id == account.id))
    return True
