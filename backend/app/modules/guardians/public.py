"""Guardian lifecycle operations within caller-owned transactions."""

from uuid import UUID

from sqlalchemy import case, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.modules.guardians.models import GuardianLink
from app.shared.privacy_export import ExportBudget


async def clear_shared_check_in_async(session: AsyncSession, owner_uuid: UUID, check_in_uuid: UUID) -> None:
    """Withdraw this visit without removing the guardian pairing itself.

    The caller holds the skater's account lock, also used by share_check_in.
    """
    await session.execute(update(GuardianLink).where(
        GuardianLink.skater_uuid == owner_uuid,
        GuardianLink.shared_check_in_uuid == check_in_uuid,
    ).values(shared_check_in_id=None, shared_check_in_uuid=None))


async def revoke_account_pairings_async(session: AsyncSession, user_id: int) -> None:
    await session.execute(delete(GuardianLink).where(or_(
        GuardianLink.skater_id == user_id, GuardianLink.guardian_id == user_id,
    )))


async def export_account_pairings_async(session: AsyncSession, user_id: int, owner_uuid: UUID, budget: ExportBudget) -> list[dict]:
    skater = GuardianLink.skater_uuid == owner_uuid
    return await budget.collect(session, select(
        case((skater, GuardianLink.guardian_uuid), else_=GuardianLink.skater_uuid).label("peer_uuid"),
        case((skater, "skater"), else_="guardian").label("role"),
        GuardianLink.confirmed, GuardianLink.expires_at,
    ).where(or_(
        skater & (GuardianLink.skater_id == user_id),
        (GuardianLink.guardian_uuid == owner_uuid) & (GuardianLink.guardian_id == user_id),
    )).order_by(GuardianLink.skater_id))


def revoke_account_pairings(session: Session, user_id: int) -> None:
    """Remove trust involving an account in either guardian role."""
    session.execute(
        delete(GuardianLink).where(
            or_(GuardianLink.skater_id == user_id, GuardianLink.guardian_id == user_id)
        )
    )
