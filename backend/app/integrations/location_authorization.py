"""Atomic live-location authorization read model.

Transitional cross-domain SQL: retain the combined viewer authorization query
until an equivalent consistent authorization projection exists.
"""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, func, or_, select, tuple_
from sqlalchemy.orm import aliased

from app.modules.auth import sessions as security
from app.modules.auth.models import AuthSession
from app.modules.friends.models import Friendship, FriendshipStatus
from app.modules.location.models import LocationShare, ShareRevision
from app.modules.users.models import User
from app.shared.db.session import SessionLocal
from app.shared.db.async_session import AsyncSessionLocal


def _viewer_statement(identity: security.SessionIdentity, now: datetime, sharer_uuid: UUID, *, include_revision: bool = False):
    broadcaster = aliased(User)
    broadcaster_session = aliased(AuthSession)
    broadcaster_authorized = (
        select(broadcaster_session.id)
        .select_from(broadcaster_session)
        .join(broadcaster, (broadcaster.id == broadcaster_session.user_id)
              & (broadcaster.stable_id == broadcaster_session.user_uuid))
        .where(
            broadcaster_session.id == identity.session_id,
            broadcaster_session.user_id == identity.user_id,
            broadcaster_session.user_uuid == sharer_uuid,
            broadcaster_session.expires_at > now,
            broadcaster.is_active.is_(True),
            broadcaster.is_youth.is_(False),
            broadcaster.is_superuser.is_(False) | broadcaster_session.admin_mfa_verified.is_(True),
        )
        .correlate(None)
        .exists()
    )
    statement = (
        select(AuthSession.user_id, AuthSession.id)
        .join(User, (User.id == AuthSession.user_id) & (User.stable_id == AuthSession.user_uuid))
        .join(LocationShare, (LocationShare.viewer_id == AuthSession.user_id)
              & (LocationShare.viewer_uuid == AuthSession.user_uuid))
        .where(
            broadcaster_authorized,
            LocationShare.sharer_id == identity.user_id,
            LocationShare.sharer_uuid == sharer_uuid,
            LocationShare.expires_at > now,
            AuthSession.expires_at > now,
            User.is_active.is_(True),
            User.is_youth.is_(False),
            User.is_superuser.is_(False) | AuthSession.admin_mfa_verified.is_(True),
            select(Friendship.id)
            .where(
                Friendship.status == FriendshipStatus.accepted,
                (
                    (Friendship.requester_id == identity.user_id)
                    & (Friendship.requester_uuid == sharer_uuid)
                    & (Friendship.addressee_id == AuthSession.user_id)
                    & (Friendship.addressee_uuid == AuthSession.user_uuid)
                )
                | (
                    (Friendship.addressee_id == identity.user_id)
                    & (Friendship.addressee_uuid == sharer_uuid)
                    & (Friendship.requester_id == AuthSession.user_id)
                    & (Friendship.requester_uuid == AuthSession.user_uuid)
                ),
            )
            .exists(),
        )
    )

    if include_revision:
        statement = statement.outerjoin(ShareRevision, and_(
            ShareRevision.owner_id == LocationShare.sharer_id,
            ShareRevision.recipient_id == LocationShare.viewer_id,
            ShareRevision.kind == 'location',
        )).where(or_(
            ShareRevision.revision.is_(None),
            and_(ShareRevision.owner_uuid == LocationShare.sharer_uuid,
                 ShareRevision.recipient_uuid == LocationShare.viewer_uuid),
        )).add_columns(func.coalesce(ShareRevision.revision, '0' * 32))
    return statement


def get_authorized_viewers(identity: security.SessionIdentity) -> set[tuple[int, str]] | None:
    with SessionLocal() as session:
        user = security.get_session_user(identity, session)
        if user is None or user.is_youth:
            return None
        sessions = session.execute(_viewer_statement(identity, datetime.now(UTC), user.stable_id))
        return {(user_id, session_id) for user_id, session_id in sessions}


async def get_authorized_viewers_async(identity: security.SessionIdentity) -> set[tuple[int, str]] | None:
    async with AsyncSessionLocal() as session:
        user = await security.get_session_user_async(identity, session)
        if user is None or user.is_youth:
            return None
        sessions = await session.execute(_viewer_statement(identity, datetime.now(UTC), user.stable_id))
        return {(user_id, session_id) for user_id, session_id in sessions}


async def get_authorized_viewer_revisions_async(
    identity: security.SessionIdentity,
    candidates: set[tuple[int, str]] | None = None,
    *,
    limit: int = 256,
) -> dict[tuple[int, str], str] | None:
    """Current UUID-bound authorization and revision in one bounded read.

    None means authorization could not be established. Never truncate a
    recipient set silently or authorize recipients absent from the event.
    """
    if not 1 <= limit <= 256 or (candidates is not None and len(candidates) > limit):
        return None
    if candidates is not None and not candidates:
        return {}
    async with AsyncSessionLocal() as session:
        user = await security.get_session_user_async(identity, session)
        if user is None or user.is_youth or not user.is_active:
            return None
        statement = _viewer_statement(identity, datetime.now(UTC), user.stable_id, include_revision=True)
        if candidates is not None:
            statement = statement.where(tuple_(AuthSession.user_id, AuthSession.id).in_(candidates))
        rows = (await session.execute(statement.limit(limit + 1))).all()
        if len(rows) > limit:
            return None
        return {(user_id, session_id): revision for user_id, session_id, revision in rows}
