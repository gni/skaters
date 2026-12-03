from typing import Annotated, Literal
from uuid import uuid4

from fastapi import Header, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.modules.friends.public import are_accepted_friends, are_accepted_friends_async
from app.modules.location.models import ShareRevision
from app.modules.users.public import get_account_uuids, get_account_uuids_async

ShareKind = Literal["location", "meetup"]
SharePrecondition = Annotated[
    str | None,
    Header(
        alias="X-Skater-Share-Revision",
        pattern=r"^[0-9a-f]{32}$",
        min_length=32,
        max_length=32,
    ),
]
_INITIAL_REVISION = "0" * 32


async def current_revision_async(
    session: AsyncSession, owner_id: int, recipient_id: int, kind: ShareKind
) -> str:
    row = await session.get(ShareRevision, (owner_id, recipient_id, kind))
    if row is None:
        return _INITIAL_REVISION
    identities = await get_account_uuids_async(session, {owner_id, recipient_id})
    if (owner_id not in identities or recipient_id not in identities
        or row.owner_uuid != identities[owner_id]
        or row.recipient_uuid != identities[recipient_id]):
        raise HTTPException(status_code=503, detail="Sharing revision unavailable")
    return row.revision


async def require_revision_async(
    session: AsyncSession,
    owner_id: int,
    recipient_id: int,
    kind: ShareKind,
    expected: str | None,
) -> None:
    if expected is None:
        raise HTTPException(
            status_code=428, detail="Refresh sharing status before continuing."
        )
    if expected != await current_revision_async(session, owner_id, recipient_id, kind):
        raise HTTPException(
            status_code=412, detail="Sharing status changed. Refresh and try again."
        )


async def advance_revision_async(
    session: AsyncSession, owner_id: int, recipient_id: int, kind: ShareKind
) -> None:
    identities = await get_account_uuids_async(session, {owner_id, recipient_id})
    if owner_id not in identities or recipient_id not in identities:
        raise HTTPException(status_code=404, detail="User not found")
    row = await session.get(ShareRevision, (owner_id, recipient_id, kind))
    revision = uuid4().hex
    if row is None:
        session.add(ShareRevision(
            owner_id=owner_id,
            owner_uuid=identities[owner_id],
            recipient_id=recipient_id,
            recipient_uuid=identities[recipient_id],
            kind=kind,
            revision=revision,
        ))
    else:
        row.owner_uuid = identities[owner_id]
        row.recipient_uuid = identities[recipient_id]
        row.revision = revision


async def invalidate_revision_async(
    session: AsyncSession, owner_id: int, recipient_id: int, kind: ShareKind
) -> None:
    # Invalidation must not be obstructed by a malformed legacy revision.
    existing = await session.get(ShareRevision, (owner_id, recipient_id, kind))
    if existing is not None or await are_accepted_friends_async(session, owner_id, recipient_id):
        await advance_revision_async(session, owner_id, recipient_id, kind)


def current_revision(
    session: Session, owner_id: int, recipient_id: int, kind: ShareKind
) -> str:
    row = session.get(ShareRevision, (owner_id, recipient_id, kind))
    if row is None:
        return _INITIAL_REVISION
    identities = get_account_uuids(session, {owner_id, recipient_id})
    if (owner_id not in identities or recipient_id not in identities
        or row.owner_uuid != identities[owner_id]
        or row.recipient_uuid != identities[recipient_id]):
        raise HTTPException(status_code=503, detail="Sharing revision unavailable")
    return row.revision


def require_revision(
    session: Session,
    owner_id: int,
    recipient_id: int,
    kind: ShareKind,
    expected: str | None,
) -> None:
    if expected is None:
        raise HTTPException(
            status_code=428, detail="Refresh sharing status before continuing."
        )
    if expected != current_revision(session, owner_id, recipient_id, kind):
        raise HTTPException(
            status_code=412, detail="Sharing status changed. Refresh and try again."
        )


def advance_revision(
    session: Session, owner_id: int, recipient_id: int, kind: ShareKind
) -> None:
    identities = get_account_uuids(session, {owner_id, recipient_id})
    if owner_id not in identities or recipient_id not in identities:
        raise HTTPException(status_code=404, detail="User not found")
    row = session.get(ShareRevision, (owner_id, recipient_id, kind))
    revision = uuid4().hex
    if row is None:
        session.add(
            ShareRevision(
                owner_id=owner_id,
                owner_uuid=identities[owner_id],
                recipient_id=recipient_id,
                recipient_uuid=identities[recipient_id],
                kind=kind,
                revision=revision,
            )
        )
    else:
        row.owner_uuid = identities[owner_id]
        row.recipient_uuid = identities[recipient_id]
        row.revision = revision


def invalidate_revision(
    session: Session, owner_id: int, recipient_id: int, kind: ShareKind
) -> None:
    existing = session.get(ShareRevision, (owner_id, recipient_id, kind))
    if existing is not None or are_accepted_friends(session, owner_id, recipient_id):
        advance_revision(session, owner_id, recipient_id, kind)
