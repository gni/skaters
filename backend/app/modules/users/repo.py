from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, joinedload

import app.modules.auth.contracts as auth_contracts
import app.modules.users.contracts as users_contracts
from app.modules.users import models


class AsyncUserRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def lock_profile(self, user_id: int) -> models.Profile:
        statement = (
            select(models.Profile)
            .where(models.Profile.user_id == user_id)
            .execution_options(populate_existing=True)
        )
        if self.db.get_bind().dialect.name == "postgresql":
            statement = statement.with_for_update(of=models.Profile)
        else:
            await self.db.execute(
                update(models.Profile)
                .where(models.Profile.user_id == user_id)
                .values(user_id=models.Profile.user_id)
                .execution_options(synchronize_session=False)
            )
        return (await self.db.scalars(statement)).one()


    async def update_profile_by_id(
        self, user_id: int, profile_in: users_contracts.ProfileUpdate
    ) -> models.Profile:
        profile = await self.lock_profile(user_id)
        updates = profile_in.model_dump(exclude_unset=True)
        if "username" in updates:
            profile.username = updates["username"]
        if "full_name" in updates:
            profile.full_name = updates["full_name"]
        if "marker_emoji" in updates:
            profile.marker_emoji = updates["marker_emoji"]
        if "country_code" in updates:
            profile.country_code = updates["country_code"]
        await self.db.flush()
        return profile


class UserRepository:
    def __init__(self, db: Session):
        self.db = db

    def get(self, user_id: int) -> models.User | None:
        return self.db.get(models.User, user_id)

    def lock_profile(self, user_id: int) -> models.Profile:
        statement = (
            select(models.Profile)
            .where(models.Profile.user_id == user_id)
            .execution_options(populate_existing=True)
        )

        if self.db.get_bind().dialect.name == "postgresql":
            statement = statement.with_for_update(of=models.Profile)
        else:
            # SQLite does not support SELECT FOR UPDATE.
            # Preserve its existing write-lock strategy.
            self.db.execute(
                update(models.Profile)
                .where(models.Profile.user_id == user_id)
                .values(user_id=models.Profile.user_id)
                .execution_options(synchronize_session=False)
            )

        return self.db.scalars(statement).one()

    def get_by_email(self, email: str) -> models.User | None:
        return self.db.execute(
            select(models.User)
            .options(joinedload(models.User.profile))
            .filter(models.User.email == email)
        ).scalar_one_or_none()

    def get_by_username(self, username: str) -> models.User | None:
        return self.db.execute(
            select(models.User)
            .join(models.Profile)
            .filter(func.lower(models.Profile.username) == username.lower())
        ).scalar_one_or_none()

    def create(self, user: auth_contracts.UserCreate, hashed_password: str) -> models.User:
        db_profile = models.Profile(
            username=user.username, country_code=user.country_code
        )
        db_user = models.User(
            email=user.email,
            hashed_password=hashed_password,
            profile=db_profile,
            is_youth=user.is_youth,
        )
        self.db.add(db_user)
        self.db.flush()
        return db_user

    def update_profile(
        self, db_user: models.User, profile_in: users_contracts.ProfileUpdate
    ) -> models.Profile:
        return self.update_profile_by_id(db_user.id, profile_in)

    def update_profile_by_id(
        self, user_id: int, profile_in: users_contracts.ProfileUpdate
    ) -> models.Profile:
        profile = self.lock_profile(user_id)
        updates = profile_in.model_dump(exclude_unset=True)
        if "username" in updates:
            profile.username = updates["username"]
        if "full_name" in updates:
            profile.full_name = updates["full_name"]
        if "marker_emoji" in updates:
            profile.marker_emoji = updates["marker_emoji"]
        if "country_code" in updates:
            profile.country_code = updates["country_code"]
        self.db.flush()
        return profile

    def update_password_hash(self, user_id: int, new_hash: str) -> models.User:
        user = self.db.get(models.User, user_id)
        user.hashed_password = new_hash
        self.db.add(user)
        self.db.flush()
        return user
