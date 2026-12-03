from fastapi import Response
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.friends.contracts as friends_contracts
from app.modules.auth.public import Principal
from app.modules.friends import models
from app.modules.friends.async_repo import AsyncFriendshipRepository
from app.modules.users.public import get_public_profiles_async
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def get_user_friends(
    http_response: Response,
    current_user: Principal,
    session: AsyncSession,
    limit: int = 50,
    after: str | None = None,
) -> friends_contracts.FriendsResponse:
    scope, filters = "friends:list", (limit,)
    after = decode_page_id(after, current_user.id, scope, filters)
    response = friends_contracts.FriendsResponse(
        accepted=[], pending_incoming=[], pending_outgoing=[]
    )
    if current_user.is_youth:
        return response
    friendships = await AsyncFriendshipRepository(session).get_page_for_user(
        current_user.id, limit + 1, after
    )
    if len(friendships) > limit:
        http_response.headers["X-Skaters-Next-After"] = encode_page_cursor(
            current_user.id, scope, filters, (friendships[limit - 1].id,)
        )
    other_ids = {
        row.addressee_id if row.requester_id == current_user.id else row.requester_id
        for row in friendships[:limit]
    }
    profiles = await get_public_profiles_async(session, other_ids, adults_only=True)
    for friendship in friendships[:limit]:
        outgoing = friendship.requester_id == current_user.id
        friend = profiles.get(
            friendship.addressee_id if outgoing else friendship.requester_id
        )
        if friend is None:
            continue
        result = friends_contracts.Friendship(
            id=friendship.id, friend=friend, status=friendship.status
        )
        if friendship.status == models.FriendshipStatus.accepted:
            response.accepted.append(result)
        elif friendship.status == models.FriendshipStatus.pending:
            (
                response.pending_outgoing if outgoing else response.pending_incoming
            ).append(result)
    return response
