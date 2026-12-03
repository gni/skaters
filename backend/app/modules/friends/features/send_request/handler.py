from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.friends.contracts as friends_contracts
from app.modules.auth.public import Principal
from app.modules.friends import async_repo as repo
from app.modules.users.public import find_account_by_username_async, get_account_async, get_account_uuids_async
from app.shared.security.rate_limit import auth_attempt_budget

_FRIEND_REQUEST_ATTEMPTS = auth_attempt_budget(
    "friends:request-user", attempts=10, seconds=600
)
_MAX_PENDING_OUTGOING = 25


async def send_friend_request(
    payload: friends_contracts.FriendRequest, current_user: Principal, session: AsyncSession
):
    repository = repo.AsyncFriendshipRepository(session)
    if current_user.is_youth:
        raise HTTPException(
            status_code=403, detail="Younger accounts use private guardian pairing"
        )
    if not current_user.username:
        raise HTTPException(
            status_code=409,
            detail="Choose a username in your profile before sending a friend request",
        )
    await run_in_threadpool(_FRIEND_REQUEST_ATTEMPTS.check, current_user.id)
    addressee = await find_account_by_username_async(session, payload.username)
    if not addressee or not addressee.is_active or addressee.is_youth:
        raise HTTPException(status_code=404, detail="User not found")
    if addressee.id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot add yourself as a friend")
    await repository.lock_pair(current_user.id, addressee.id, lock_requester=True)
    requester = await get_account_async(session, current_user.id)
    recipient = await find_account_by_username_async(session, payload.username)
    identities = await get_account_uuids_async(session, {current_user.id, addressee.id})
    if (requester is None or not requester.is_active or requester.is_youth
            or identities.get(current_user.id) != current_user.stable_id
            or recipient is None or recipient.id != addressee.id
            or not recipient.is_active or recipient.is_youth):
        raise HTTPException(status_code=404, detail="User not found")
    pairs = [(current_user.id, addressee.id), (addressee.id, current_user.id)]
    if (
        await repo.has_block_between(session, pairs)
    ):
        raise HTTPException(status_code=404, detail="User not found")
    if await repository.find(current_user.id, addressee.id):
        raise HTTPException(
            status_code=409, detail="Friendship already exists or is pending"
        )
    if await repository.has_pending_request_limit(
        current_user.id, _MAX_PENDING_OUTGOING
    ):
        raise HTTPException(
            status_code=409, detail="You have too many pending outgoing friend requests"
        )
    try:
        await repository.create_request(current_user.id, addressee.id)
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=409, detail="Friendship already exists or is pending"
        ) from exc
    return {"message": "Friend request sent"}
