"""Friendship queries and serialization locks for other business modules."""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import case, delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.modules.friends.async_repo import AsyncFriendshipRepository

from app.modules.friends.models import AccountAbuseReport, Friendship, FriendshipStatus, UserBlock
from app.modules.friends.repo import FriendshipRepository
from app.shared.privacy_export import ExportBudget
from app.modules.friends.contracts import AccountAbuseReview
from app.modules.users.public import get_account_async, get_account_uuids_async, lock_profile_row_async
from app.shared.time import as_utc


async def erase_account_relationships_async(session: AsyncSession, user_id: int) -> None:
    """Remove both sides of relationships and private reports involving the locked account."""
    await session.execute(delete(AccountAbuseReport).where(or_(
        AccountAbuseReport.reporter_id == user_id, AccountAbuseReport.target_id == user_id,
    )))
    await session.execute(delete(Friendship).where(or_(
        Friendship.requester_id == user_id, Friendship.addressee_id == user_id,
    )))
    await session.execute(delete(UserBlock).where(or_(
        UserBlock.blocker_id == user_id, UserBlock.blocked_id == user_id,
    )))


async def export_account_relationships_async(session: AsyncSession, user_id: int, owner_uuid: UUID, budget: ExportBudget) -> dict:
    outgoing = Friendship.requester_uuid == owner_uuid
    incoming = Friendship.addressee_uuid == owner_uuid
    friendships = await budget.collect(session, select(
        case((outgoing, Friendship.addressee_uuid), else_=Friendship.requester_uuid).label("peer_uuid"),
        case((outgoing, "outgoing"), else_="incoming").label("direction"),
        Friendship.status, Friendship.created_at,
    ).where(or_(
        outgoing & (Friendship.requester_id == user_id),
        incoming & (Friendship.addressee_id == user_id),
    )).order_by(Friendship.id))
    # Other people's private block lists must not be disclosed.
    blocks = await budget.collect(session, select(
        UserBlock.blocked_uuid.label("peer_uuid"),
    ).where(UserBlock.blocker_uuid == owner_uuid, UserBlock.blocker_id == user_id).order_by(UserBlock.blocked_id))
    reports = await budget.collect(session, select(
        AccountAbuseReport.target_uuid.label('peer_uuid'), AccountAbuseReport.category,
        AccountAbuseReport.note, AccountAbuseReport.reported_username, AccountAbuseReport.created_at,
    ).where(AccountAbuseReport.reporter_uuid == owner_uuid, AccountAbuseReport.reporter_id == user_id).order_by(AccountAbuseReport.id))
    return {"friendships": friendships, "outgoing_blocks": blocks, "outgoing_abuse_reports": reports}


async def pending_abuse_reports_async(session: AsyncSession, limit: int, before: int | None) -> list[AccountAbuseReview]:
    report = AccountAbuseReport
    statement = select(report)
    if before is not None:
        statement = statement.where(report.id < before)
    rows = list(await session.scalars(statement.order_by(report.id.desc()).limit(limit)))
    identities = await get_account_uuids_async(session, {row.target_id for row in rows})
    results = []
    for row in rows:
        if identities.get(row.target_id) != row.target_uuid:
            raise HTTPException(status_code=503, detail='Report identity unavailable')
        target = await get_account_async(session, row.target_id)
        results.append(AccountAbuseReview(
            id=row.id, target_id=row.target_id, category=row.category, note=row.note,
            reported_username=row.reported_username, current_username=target.username if target else None,
            target_active=bool(target and target.is_active), created_at=as_utc(row.created_at),
        ))
    return results


async def claim_abuse_report_async(session: AsyncSession, report_id: int) -> tuple[int, UUID]:
    """Claim and delete the report in the caller's transaction; rollback restores it."""
    report = AccountAbuseReport
    target_id = await session.scalar(select(report.target_id).where(report.id == report_id))
    if target_id is None:
        raise HTTPException(status_code=404, detail='Account report not found')
    await lock_profile_row_async(session, target_id)
    issue = await session.get(report, report_id, populate_existing=True)
    if issue is None or issue.target_id != target_id:
        raise HTTPException(status_code=404, detail='Account report not found')
    identity = issue.target_uuid
    identities = await get_account_uuids_async(session, {target_id})
    if identities.get(target_id) != identity:
        raise HTTPException(status_code=409, detail='Reported account is no longer available')
    claimed = await session.execute(delete(report).where(report.id == report_id, report.target_id == target_id, report.target_uuid == identity).execution_options(synchronize_session=False))
    if claimed.rowcount != 1:
        raise HTTPException(status_code=404, detail='Account report not found')
    return target_id, identity


async def are_accepted_friends_async(
    session: AsyncSession, first_id: int, second_id: int
) -> bool:
    friendship = await AsyncFriendshipRepository(session).find(first_id, second_id)
    return friendship is not None and friendship.status == FriendshipStatus.accepted


async def lock_pair_async(
    session: AsyncSession, first_id: int, second_id: int, *, lock_requester: bool = False
) -> None:
    await AsyncFriendshipRepository(session).lock_pair(
        first_id, second_id, lock_requester=lock_requester
    )


def are_accepted_friends(session: Session, first_id: int, second_id: int) -> bool:
    friendship = FriendshipRepository(session).find(first_id, second_id)
    return friendship is not None and friendship.status == FriendshipStatus.accepted


def lock_pair(
    session: Session, first_id: int, second_id: int, *, lock_requester: bool = False
) -> None:
    FriendshipRepository(session).lock_pair(
        first_id, second_id, lock_requester=lock_requester
    )
