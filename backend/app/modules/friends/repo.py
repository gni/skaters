"""Synchronous friendship queries for remaining public maintenance contracts.

Request persistence is owned by async_repo. Callers own transactions.
"""

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.modules.friends import models
from app.modules.users.public import get_account_uuids, lock_profile_row


class FriendshipRepository:
    def __init__(self, db: Session):
        self.db = db

    def lock_pair(
        self, user1_id: int, user2_id: int, *, lock_requester: bool = False
    ) -> None:
        lower_id = min(user1_id, user2_id)
        lock_ids = (
            (lower_id, user1_id)
            if lock_requester and user1_id != lower_id
            else (lower_id,)
        )
        for user_id in lock_ids:
            lock_profile_row(self.db, user_id)

    def find(self, user1_id: int, user2_id: int) -> models.Friendship | None:
        identities = get_account_uuids(self.db, {user1_id, user2_id})
        if user1_id not in identities or user2_id not in identities:
            return None
        return self.db.execute(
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
        ).scalar_one_or_none()
