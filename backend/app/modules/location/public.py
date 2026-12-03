"""Location-sharing revocation within a caller-owned transaction."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import String, case, delete, func, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.modules.location.models import LocationShare, ShareRevision
from app.modules.location.revisions import (
    SharePrecondition,
    advance_revision,
    advance_revision_async,
    current_revision,
    current_revision_async,
    invalidate_revision,
    invalidate_revision_async,
    require_revision,
    require_revision_async,
)
from app.modules.location.websocket_manager import manager as _websocket_manager
from app.shared.privacy_export import ExportBudget


def revoke_between(session: Session, first_id: int, second_id: int) -> None:
    pairs = [(first_id, second_id), (second_id, first_id)]
    session.execute(
        delete(LocationShare).where(
            tuple_(LocationShare.sharer_id, LocationShare.viewer_id).in_(pairs)
        )
    )

async def revoke_between_async(
    session: AsyncSession, first_id: int, second_id: int
) -> None:
    pairs = [(first_id, second_id), (second_id, first_id)]
    await session.execute(
        delete(LocationShare).where(
            tuple_(LocationShare.sharer_id, LocationShare.viewer_id).in_(pairs)
        )
    )


async def disconnect_deleted_account_async(user_id: int) -> None:
    await _websocket_manager.disconnect_account(user_id)


async def notify_location_removed_async(viewer_id: int, sharer_id: int) -> None:
    """Publish removal after commit, including from workers without sockets."""
    await _websocket_manager.notify_location_removed_async(viewer_id, sharer_id)


async def erase_account_shares_async(session: AsyncSession, user_id: int) -> set[int]:
    """Remove shares/revisions and return viewers to notify only after commit."""
    viewers = set(await session.scalars(select(LocationShare.viewer_id).where(
        LocationShare.sharer_id == user_id,
    )))
    await session.execute(delete(LocationShare).where(or_(
        LocationShare.sharer_id == user_id, LocationShare.viewer_id == user_id,
    )))
    await session.execute(delete(ShareRevision).where(or_(
        ShareRevision.owner_id == user_id, ShareRevision.recipient_id == user_id,
    )))
    return viewers


async def revoke_account_shares_for_containment_async(session: AsyncSession, user_id: int) -> set[int]:
    """Withdraw access while retaining invalidated revision preconditions."""
    viewers = set(await session.scalars(select(LocationShare.viewer_id).where(
        LocationShare.sharer_id == user_id,
    )))
    await session.execute(delete(LocationShare).where(or_(
        LocationShare.sharer_id == user_id, LocationShare.viewer_id == user_id,
    )))
    await session.execute(update(ShareRevision).where(or_(
        ShareRevision.owner_id == user_id, ShareRevision.recipient_id == user_id,
    )).values(revision=uuid4().hex))
    return viewers


async def export_account_shares_async(session: AsyncSession, user_id: int, owner_uuid: UUID, now: datetime, budget: ExportBudget) -> list[dict]:
    outgoing = LocationShare.sharer_uuid == owner_uuid
    return await budget.collect(session, select(
        case((outgoing, LocationShare.viewer_uuid), else_=LocationShare.sharer_uuid).label("peer_uuid"),
        case((outgoing, "outgoing"), else_="incoming").label("direction"),
        LocationShare.created_at, LocationShare.expires_at,
    ).where(or_(
        outgoing & (LocationShare.sharer_id == user_id),
        (LocationShare.viewer_uuid == owner_uuid) & (LocationShare.viewer_id == user_id),
    ), LocationShare.expires_at > now).order_by(LocationShare.id))


def revoke_account_shares(session: Session, user_id: int) -> None:
    session.execute(delete(LocationShare).where(or_(
        LocationShare.sharer_id == user_id,
        LocationShare.viewer_id == user_id,
    )))


def invalidate_account_revisions(session: Session, user_id: int) -> None:
    session.execute(
        update(ShareRevision).where(or_(
            ShareRevision.owner_id == user_id,
            ShareRevision.recipient_id == user_id,
        )).values(revision=func.replace(func.gen_random_uuid().cast(String), "-", ""))
    )


def purge_expired(session: Session, cutoff: datetime) -> None:
    session.execute(delete(LocationShare).where(LocationShare.expires_at <= cutoff))


__all__ = [
    'revoke_account_shares',
    'erase_account_shares_async',
    'revoke_account_shares_for_containment_async',
    'export_account_shares_async',
    'disconnect_deleted_account_async',
    'invalidate_account_revisions',
    'purge_expired',
    'SharePrecondition',
    'advance_revision',
    'advance_revision_async',
    'current_revision',
    'current_revision_async',
    'invalidate_revision',
    'invalidate_revision_async',
    'require_revision',
    'require_revision_async',
    'revoke_between',
    'revoke_between_async',
    'notify_location_removed_async',
]
