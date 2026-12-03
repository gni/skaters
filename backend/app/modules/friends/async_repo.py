"""Asynchronous friendship persistence. Callers own transactions."""

from fastapi import HTTPException
from sqlalchemy import and_, delete, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.friends import models
from app.modules.users.public import adult_account_ids_async, get_account_uuids_async, lock_profile_row_async


class AsyncFriendshipRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def lock_pair(
        self, user1_id: int, user2_id: int, *, lock_requester: bool = False
    ) -> None:
        # Serialize relationship mutations against containment or deletion of
        # either participant. A consistent order avoids reversed-pair deadlocks.
        for user_id in sorted({user1_id, user2_id}):
            await lock_profile_row_async(self.db, user_id)

    async def has_pending_request_limit(self, requester_id: int, limit: int) -> bool:
        friendship = models.Friendship
        return (await self.db.scalar(
            select(friendship.id)
            .where(
                friendship.requester_id == requester_id,
                friendship.status == models.FriendshipStatus.pending,
            )
            .offset(limit - 1)
            .limit(1)
        )) is not None

    async def find(self, user1_id: int, user2_id: int) -> models.Friendship | None:
        identities = await get_account_uuids_async(self.db, {user1_id, user2_id})
        if user1_id not in identities or user2_id not in identities:
            return None
        result = await self.db.execute(
            select(models.Friendship).where(
                or_(
                    and_(
                        models.Friendship.requester_id == user1_id,
                        models.Friendship.requester_uuid == identities[user1_id],
                        models.Friendship.addressee_id == user2_id,
                        models.Friendship.addressee_uuid == identities[user2_id],
                    ),
                    and_(
                        models.Friendship.requester_id == user2_id,
                        models.Friendship.requester_uuid == identities[user2_id],
                        models.Friendship.addressee_id == user1_id,
                        models.Friendship.addressee_uuid == identities[user1_id],
                    ),
                )
            )
        )
        return result.scalar_one_or_none()

    async def get_request(self, request_id: int, user_id: int) -> models.Friendship | None:
        result = await self.db.execute(
            select(models.Friendship).where(
                models.Friendship.id == request_id,
                models.Friendship.addressee_id == user_id,
                models.Friendship.status == models.FriendshipStatus.pending,
            )
        )
        row = result.scalar_one_or_none()
        if row is None:
            return None
        identities = await get_account_uuids_async(self.db, {row.requester_id, row.addressee_id})
        if (row.requester_id not in identities or row.addressee_id not in identities
            or row.requester_uuid != identities[row.requester_id]
            or row.addressee_uuid != identities[row.addressee_id]):
            return None
        return row

    async def get_page_for_user(
        self, user_id: int, limit: int, after: int | None
    ) -> list[models.Friendship]:
        friendship = models.Friendship
        stmt = select(friendship).where(
            or_(friendship.requester_id == user_id, friendship.addressee_id == user_id),
            friendship.status.in_(
                (models.FriendshipStatus.accepted, models.FriendshipStatus.pending)
            ),
        )
        result: list[models.Friendship] = []
        cursor = after
        batch_size = max(limit, 100)
        while len(result) < limit:
            page = stmt if cursor is None else stmt.where(friendship.id > cursor)
            rows = list(await self.db.scalars(page.order_by(friendship.id).limit(batch_size)))
            if not rows:
                break
            other_ids = {
                row.addressee_id if row.requester_id == user_id else row.requester_id
                for row in rows
            }
            adults = await adult_account_ids_async(self.db, other_ids)
            identities = await get_account_uuids_async(self.db, other_ids | {user_id})
            result.extend(
                row for row in rows
                if (row.addressee_id if row.requester_id == user_id else row.requester_id) in adults
                and row.requester_id in identities
                and row.addressee_id in identities
                and row.requester_uuid == identities[row.requester_id]
                and row.addressee_uuid == identities[row.addressee_id]
            )
            if len(rows) < batch_size:
                break
            cursor = rows[-1].id
        return result[:limit]

    async def create_request(self, requester_id: int, addressee_id: int) -> models.Friendship:
        identities = await get_account_uuids_async(self.db, {requester_id, addressee_id})
        if requester_id not in identities or addressee_id not in identities:
            raise HTTPException(status_code=404, detail="User not found")
        friendship = models.Friendship(
            requester_id=requester_id,
            requester_uuid=identities[requester_id],
            addressee_id=addressee_id,
            addressee_uuid=identities[addressee_id],
        )
        self.db.add(friendship)
        await self.db.flush()
        return friendship

    async def accept_request(self, request_id: int, recipient_id: int) -> bool:
        request = await self.get_request(request_id, recipient_id)
        if request is None:
            return False
        friendship = models.Friendship
        result = await self.db.execute(
            update(friendship)
            .where(
                friendship.id == request_id,
                friendship.addressee_id == recipient_id,
                friendship.addressee_uuid == request.addressee_uuid,
                friendship.requester_id == request.requester_id,
                friendship.requester_uuid == request.requester_uuid,
                friendship.status == models.FriendshipStatus.pending,
            )
            .values(status=models.FriendshipStatus.accepted)
            .execution_options(synchronize_session=False)
        )
        return result.rowcount == 1


    async def get_relationship_for_end(
        self, relationship_id: int, user_id: int, status: models.FriendshipStatus
    ) -> models.Friendship | None:
        friendship = models.Friendship
        ownership = friendship.requester_id == user_id
        if status == models.FriendshipStatus.accepted:
            ownership = or_(ownership, friendship.addressee_id == user_id)
        return await self.db.scalar(
            select(friendship).where(
                friendship.id == relationship_id,
                ownership,
                friendship.status == status,
            )
        )

    async def delete_relationship(
        self, relationship: models.Friendship, status: models.FriendshipStatus
    ) -> bool:
        identities = await get_account_uuids_async(
            self.db, {relationship.requester_id, relationship.addressee_id}
        )
        if (
            identities.get(relationship.requester_id) != relationship.requester_uuid
            or identities.get(relationship.addressee_id) != relationship.addressee_uuid
            or relationship.requester_id not in identities
            or relationship.addressee_id not in identities
        ):
            return False
        friendship = models.Friendship
        result = await self.db.execute(
            delete(friendship)
            .where(
                friendship.id == relationship.id,
                friendship.requester_id == relationship.requester_id,
                friendship.requester_uuid == relationship.requester_uuid,
                friendship.addressee_id == relationship.addressee_id,
                friendship.addressee_uuid == relationship.addressee_uuid,
                friendship.status == status,
            )
            .execution_options(synchronize_session=False)
        )
        return result.rowcount == 1


async def has_block_between(session: AsyncSession, pairs: list[tuple[int, int]]) -> bool:
    return (await session.scalar(
        select(models.UserBlock.blocker_id)
        .where(tuple_(models.UserBlock.blocker_id, models.UserBlock.blocked_id).in_(pairs))
        .limit(1)
    )) is not None


async def has_block(session: AsyncSession, pair: tuple[int, int]) -> bool:
    return await session.get(models.UserBlock, pair) is not None


async def add_block(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    identities = await get_account_uuids_async(session, {blocker_id, blocked_id})
    if blocker_id not in identities or blocked_id not in identities:
        raise HTTPException(status_code=404, detail="User not found")
    session.add(models.UserBlock(
        blocker_id=blocker_id,
        blocker_uuid=identities[blocker_id],
        blocked_id=blocked_id,
        blocked_uuid=identities[blocked_id],
    ))


async def delete_friendships(session: AsyncSession, pairs: list[tuple[int, int]]) -> None:
    await session.execute(
        delete(models.Friendship).where(
            tuple_(models.Friendship.requester_id, models.Friendship.addressee_id).in_(pairs)
        )
    )


async def decline_pending_request(session: AsyncSession, request_id: int, user_id: int) -> bool:
    result = await session.execute(
        delete(models.Friendship).where(
            models.Friendship.id == request_id,
            models.Friendship.addressee_id == user_id,
            models.Friendship.status == models.FriendshipStatus.pending,
        )
    )
    return result.rowcount == 1


async def list_blocked_ids(
    session: AsyncSession, user_id: int, limit: int, after: int | None
) -> list[int]:
    block = models.UserBlock
    stmt = select(block.blocked_id).where(block.blocker_id == user_id)
    if after is not None:
        stmt = stmt.where(block.blocked_id > after)
    return list(await session.scalars(stmt.order_by(block.blocked_id).limit(limit + 1)))


async def remove_block(session: AsyncSession, blocker_id: int, blocked_id: int) -> None:
    await session.execute(
        delete(models.UserBlock).where(
            models.UserBlock.blocker_id == blocker_id,
            models.UserBlock.blocked_id == blocked_id,
        )
    )
