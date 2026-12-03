"""Meetup-sharing revocation within a caller-owned transaction."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.modules.meetups.models import MeetupSpot
from app.shared.privacy_export import ExportBudget


async def revoke_account_spots_async(session: AsyncSession, user_id: int) -> None:
    await session.execute(delete(MeetupSpot).where(or_(
        MeetupSpot.owner_id == user_id, MeetupSpot.friend_id == user_id,
    )))


async def export_account_meetups_async(session: AsyncSession, user_id: int, owner_uuid: UUID, now: datetime, budget: ExportBudget) -> list[dict]:
    # Include the requesting user's pins, never another person's private GPS coordinates.
    return await budget.collect(session, select(
        MeetupSpot.friend_uuid.label("peer_uuid"), MeetupSpot.latitude,
        MeetupSpot.longitude, MeetupSpot.expires_at,
    ).where(MeetupSpot.owner_uuid == owner_uuid, MeetupSpot.owner_id == user_id,
            MeetupSpot.expires_at > now).order_by(MeetupSpot.friend_id))


def revoke_account_spots(session: Session, user_id: int) -> None:
    session.execute(delete(MeetupSpot).where(or_(
        MeetupSpot.owner_id == user_id,
        MeetupSpot.friend_id == user_id,
    )))


def purge_expired(session: Session, cutoff: datetime) -> None:
    session.execute(delete(MeetupSpot).where(MeetupSpot.expires_at <= cutoff))


async def revoke_between_async(
    session: AsyncSession, first_id: int, second_id: int
) -> None:
    pairs = [(first_id, second_id), (second_id, first_id)]
    await session.execute(
        delete(MeetupSpot).where(
            tuple_(MeetupSpot.owner_id, MeetupSpot.friend_id).in_(pairs)
        )
    )


def revoke_between(session: Session, first_id: int, second_id: int) -> None:
    pairs = [(first_id, second_id), (second_id, first_id)]
    session.execute(
        delete(MeetupSpot).where(
            tuple_(MeetupSpot.owner_id, MeetupSpot.friend_id).in_(pairs)
        )
    )
