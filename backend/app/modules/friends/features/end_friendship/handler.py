from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.friends.async_repo import AsyncFriendshipRepository
from app.modules.friends.models import FriendshipStatus
from app.modules.location.public import (
    advance_revision_async,
    notify_location_removed_async,
    revoke_between_async as revoke_location_between,
)
from app.modules.meetups.public import revoke_between_async as revoke_meetups_between


async def _end_relationship(
    relationship_id: int,
    current_user: Principal,
    session: AsyncSession,
    expected_status: FriendshipStatus,
) -> None:
    not_found = "Friendship or request not found"
    if current_user.is_youth:
        raise HTTPException(status_code=404, detail=not_found)

    repository = AsyncFriendshipRepository(session)
    relationship = await repository.get_relationship_for_end(
        relationship_id, current_user.id, expected_status
    )
    if relationship is None:
        raise HTTPException(status_code=404, detail=not_found)

    owner_uuid = (
        relationship.requester_uuid
        if relationship.requester_id == current_user.id
        else relationship.addressee_uuid
    )
    if owner_uuid != current_user.stable_id:
        raise HTTPException(status_code=404, detail=not_found)

    other_id = (
        relationship.addressee_id
        if relationship.requester_id == current_user.id
        else relationship.requester_id
    )
    await repository.lock_pair(current_user.id, other_id)

    if not await repository.delete_relationship(relationship, expected_status):
        raise HTTPException(status_code=404, detail=not_found)

    pairs = ((current_user.id, other_id), (other_id, current_user.id))
    if expected_status == FriendshipStatus.accepted:
        await revoke_location_between(session, current_user.id, other_id)
        await revoke_meetups_between(session, current_user.id, other_id)
        for owner_id, recipient_id in pairs:
            await advance_revision_async(session, owner_id, recipient_id, "location")
            await advance_revision_async(session, owner_id, recipient_id, "meetup")

    await session.commit()

    if expected_status == FriendshipStatus.accepted:
        for owner_id, recipient_id in pairs:
            await notify_location_removed_async(recipient_id, owner_id)


async def cancel_friend_request(
    request_id: int, current_user: Principal, session: AsyncSession
) -> None:
    await _end_relationship(
        request_id, current_user, session, FriendshipStatus.pending
    )


async def remove_friendship(
    friendship_id: int, current_user: Principal, session: AsyncSession
) -> None:
    await _end_relationship(
        friendship_id, current_user, session, FriendshipStatus.accepted
    )
