"""Consistent guardian visibility snapshot across domain schemas."""

from datetime import datetime

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, aliased

from app.modules.guardians.models import GuardianLink
from app.modules.skateparks.models import CheckIn, Skatepark
from app.modules.users.models import Profile, User


from app.modules.guardians.contracts import PairingSnapshot


def _pairing_statement(user_id: int, is_youth: bool, now: datetime):
    link = GuardianLink
    account = User
    viewer = aliased(User)
    profile = Profile
    visit = CheckIn
    park = Skatepark
    criterion = link.skater_id == user_id if is_youth else link.guardian_id == user_id
    other_id = link.guardian_id if is_youth else link.skater_id
    other_uuid = link.guardian_uuid if is_youth else link.skater_uuid
    viewer_uuid = link.skater_uuid if is_youth else link.guardian_uuid
    statement = (
        select(
            link.skater_id, link.guardian_id, link.confirmed,
            link.invite_digest, link.expires_at,
            account.id.label('active_account_id'), profile.username,
            visit.timestamp, park.name.label('park_name'),
        )
        .select_from(link)
        .join(viewer, and_(
            viewer.id == user_id,
            viewer.stable_id == viewer_uuid,
            viewer.is_active.is_(True),
            viewer.is_youth.is_(is_youth),
        ))
        .outerjoin(account, and_(account.id == other_id, account.stable_id == other_uuid, account.is_active.is_(True)))
        .outerjoin(profile, profile.user_id == account.id)
        .outerjoin(
            visit,
            and_(
                link.confirmed.is_(True),
                account.id.is_not(None),
                visit.stable_id == link.shared_check_in_uuid,
                visit.id == link.shared_check_in_id,
                visit.user_id == link.skater_id,
                visit.user_uuid == link.skater_uuid,
            ),
        )
        .outerjoin(park, park.id == visit.skatepark_id)
        .where(criterion, link.confirmed.is_(True) | (link.expires_at > now))
        .order_by(link.skater_id)
    )
    return statement


def list_pairing_snapshots(session: Session, user_id: int, is_youth: bool, now: datetime) -> list[PairingSnapshot]:
    return [PairingSnapshot(*row) for row in session.execute(_pairing_statement(user_id, is_youth, now))]


async def list_pairing_snapshots_async(
    session: AsyncSession, user_id: int, is_youth: bool, now: datetime
) -> list[PairingSnapshot]:
    result = await session.execute(_pairing_statement(user_id, is_youth, now))
    return [PairingSnapshot(*row) for row in result]
