"""Account operations available to other business modules."""

from dataclasses import dataclass, field
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

import app.modules.auth.contracts as auth_contracts
import app.modules.users.contracts as users_contracts
from app.modules.users.models import Profile, User
from app.modules.users.repo import AsyncUserRepository, UserRepository


@dataclass(frozen=True, slots=True)
class LoginAccount:
    id: int
    is_active: bool
    hashed_password: str = field(repr=False)


async def get_login_account_async(session: AsyncSession, email: str) -> LoginAccount | None:
    result = await session.execute(
        select(User.id, User.is_active, User.hashed_password).where(User.email == email)
    )
    row = result.one_or_none()
    return LoginAccount(row.id, bool(row.is_active), row.hashed_password) if row is not None else None


async def registration_conflicts_async(
    session: AsyncSession, email: str, username: str | None
) -> bool:
    if await session.scalar(select(User.id).where(User.email == email)) is not None:
        return True
    return username is not None and await session.scalar(
        select(Profile.user_id).where(func.lower(Profile.username) == username.lower())
    ) is not None


async def create_account_async(
    session: AsyncSession, payload: auth_contracts.PublicRegistration, hashed_password: str
) -> tuple[int, users_contracts.User]:
    profile = Profile(username=payload.username, country_code=payload.country_code)
    account = User(
        email=payload.email,
        hashed_password=hashed_password,
        profile=profile,
        is_youth=payload.is_youth,
        terms_version=payload.accepted_terms_version,
        terms_accepted_at=datetime.now(UTC),
    )
    session.add(account)
    await session.flush()
    return account.id, users_contracts.User.model_validate(account)


async def update_password_hash_async(
    session: AsyncSession, user_id: int, new_hash: str
) -> None:
    await session.execute(
        update(User).where(User.id == user_id).values(hashed_password=new_hash)
    )


async def is_administrator_async(session: AsyncSession, user_id: int) -> bool:
    return await session.scalar(select(User.is_superuser).where(User.id == user_id)) is True


@dataclass(frozen=True, slots=True)
class AdministratorIdentity:
    id: int
    stable_id: UUID
    email: str = field(repr=False)


def get_administrator_identity(session: Session, email: str) -> AdministratorIdentity | None:
    account = UserRepository(session).get_by_email(email)
    if account is None or not account.is_active or not account.is_superuser:
        return None
    return AdministratorIdentity(account.id, account.stable_id, account.email)


def lock_administrator_identity(session: Session, identity: AdministratorIdentity) -> bool:
    users = User.__table__
    result = session.execute(
        users.update().where(
            users.c.id == identity.id,
            users.c.stable_id == identity.stable_id,
            users.c.email == identity.email,
            users.c.is_active.is_(True),
            users.c.is_superuser.is_(True),
        ).values(id=users.c.id)
    )
    return result.rowcount == 1


def lock_and_check_accounts_exist(session: Session) -> bool:
    """Serialize development bootstrap against concurrent account creation."""
    from sqlalchemy import text

    session.execute(text("LOCK TABLE users.users IN SHARE ROW EXCLUSIVE MODE"))
    return session.scalar(select(User.id).limit(1)) is not None


def lock_unverified_email(session: Session, user_id: int) -> str | None:
    users = User.__table__
    result = session.execute(users.update().where(
        users.c.id == user_id,
        users.c.is_active.is_(True),
        users.c.email_verified_at.is_(None),
    ).values(id=users.c.id))
    if result.rowcount != 1:
        return None
    return session.execute(select(users.c.email).where(users.c.id == user_id)).scalar_one()


def mark_email_verified(session: Session, user_id: int, now: datetime) -> None:
    users = User.__table__
    session.execute(users.update().where(users.c.id == user_id).values(email_verified_at=now))


def lock_verified_email_account(session: Session, user_id: int, email: str) -> bool:
    users = User.__table__
    result = session.execute(users.update().where(
        users.c.id == user_id,
        users.c.email == email,
        users.c.is_active.is_(True),
        users.c.email_verified_at.is_not(None),
    ).values(id=users.c.id))
    return result.rowcount == 1


def find_verified_email_account(session: Session, email: str) -> int | None:
    users = User.__table__
    return session.execute(select(users.c.id).where(
        users.c.email == email,
        users.c.is_active.is_(True),
        users.c.email_verified_at.is_not(None),
    )).scalar_one_or_none()


def deactivate_account(session: Session, user_id: int) -> bool:
    """Disable an account and retain its write lock until transaction end."""
    users = User.__table__
    affected_id = session.scalar(
        update(users).where(users.c.id == user_id)
        .values(is_active=False).returning(users.c.id)
    )
    return affected_id is not None


async def deactivate_reported_account_async(session: AsyncSession, user_id: int, owner_uuid: UUID) -> bool:
    """Contain only the exact reported non-administrator account."""
    result = await session.execute(update(User).where(
        User.id == user_id,
        User.stable_id == owner_uuid,
        User.is_superuser.is_(False),
        User.is_youth.is_(False),
    ).values(is_active=False))
    return result.rowcount == 1


def get_account_uuids(session: Session, user_ids: set[int]) -> dict[int, UUID]:
    """Resolve immutable identities, including inactive accounts, in one query."""
    if not user_ids:
        return {}
    rows = session.execute(
        select(User.id, User.stable_id).where(User.id.in_(user_ids))
    )
    return {user_id: identity for user_id, identity in rows}


async def get_account_uuids_async(session: AsyncSession, user_ids: set[int]) -> dict[int, UUID]:
    """Resolve immutable identities, including inactive accounts, in one query."""
    if not user_ids:
        return {}
    rows = await session.execute(
        select(User.id, User.stable_id).where(User.id.in_(user_ids))
    )
    return {user_id: identity for user_id, identity in rows}


def get_active_account_uuid(session: Session, user_id: int) -> UUID | None:
    return session.scalar(
        select(User.stable_id).where(User.id == user_id, User.is_active.is_(True))
    )


async def get_active_account_uuid_async(session: AsyncSession, user_id: int) -> UUID | None:
    """Resolve a legacy account identifier to its immutable domain identity."""
    return await session.scalar(
        select(User.stable_id).where(User.id == user_id, User.is_active.is_(True))
    )


async def get_active_password_hash_async(
    session: AsyncSession, user_id: int, stable_id: UUID
) -> str | None:
    users = User.__table__
    return await session.scalar(select(users.c.hashed_password).where(
        users.c.id == user_id,
        users.c.stable_id == stable_id,
        users.c.is_active.is_(True),
    ))


def lock_active_account_for_auth(
    session: Session, user_id: int, *, verified_hash: str | None = None
) -> bool:
    users = User.__table__
    statement = users.update().where(
        users.c.id == user_id,
        users.c.is_active.is_(True),
    )
    if verified_hash is not None:
        statement = statement.where(users.c.hashed_password == verified_hash)
    result = session.execute(statement.values(id=users.c.id))
    return result.rowcount == 1


async def lock_active_account_for_auth_async(
    session: AsyncSession, user_id: int, *, verified_hash: str | None = None,
    expected_email: str | None = None,
) -> bool:
    """Lock an eligible account for authentication mutations until transaction end."""
    users = User.__table__
    statement = users.update().where(users.c.id == user_id, users.c.is_active.is_(True))
    if verified_hash is not None:
        statement = statement.where(users.c.hashed_password == verified_hash)
    if expected_email is not None:
        statement = statement.where(users.c.email == expected_email)
    result = await session.execute(statement.values(id=users.c.id))
    return result.rowcount == 1


async def lock_unverified_email_async(session: AsyncSession, user_id: int) -> str | None:
    users = User.__table__
    result = await session.execute(
        users.update().where(
            users.c.id == user_id,
            users.c.is_active.is_(True),
            users.c.email_verified_at.is_(None),
        ).values(id=users.c.id)
    )
    if result.rowcount != 1:
        return None
    return (await session.execute(select(users.c.email).where(users.c.id == user_id))).scalar_one()


async def change_verified_email_async(
    session: AsyncSession, user_id: int, owner_uuid: UUID,
    original_email: str, new_email: str, now: datetime,
) -> bool:
    """Change a verified address only under the caller's account lock."""
    users = User.__table__
    result = await session.execute(users.update().where(
        users.c.id == user_id,
        users.c.stable_id == owner_uuid,
        users.c.is_active.is_(True),
        users.c.is_superuser.is_(False),
        users.c.email == original_email,
    ).values(email=new_email, email_verified_at=now))
    return result.rowcount == 1


async def mark_email_verified_async(session: AsyncSession, user_id: int, now: datetime) -> None:
    # The caller must hold the account lock and have consumed the challenge.
    users = User.__table__
    await session.execute(users.update().where(users.c.id == user_id).values(email_verified_at=now))


async def lock_verified_email_account_async(session: AsyncSession, user_id: int, email: str) -> bool:
    users = User.__table__
    result = await session.execute(users.update().where(
        users.c.id == user_id,
        users.c.email == email,
        users.c.is_active.is_(True),
        users.c.email_verified_at.is_not(None),
    ).values(id=users.c.id))
    return result.rowcount == 1


async def find_verified_email_account_async(session: AsyncSession, email: str) -> int | None:
    return await session.scalar(select(User.id).where(
        User.email == email,
        User.is_active.is_(True),
        User.email_verified_at.is_not(None),
    ))


def get_login_account(session: Session, email: str) -> LoginAccount | None:
    account = UserRepository(session).get_by_email(email)
    if account is None:
        return None
    return LoginAccount(account.id, bool(account.is_active), account.hashed_password)


def registration_conflicts(
    session: Session, email: str, username: str | None
) -> bool:
    repository = UserRepository(session)
    return repository.get_by_email(email) is not None or (
        username is not None and repository.get_by_username(username) is not None
    )


def create_account(
    session: Session, payload: auth_contracts.UserCreate, hashed_password: str
) -> tuple[int, users_contracts.User]:
    account = UserRepository(session).create(payload, hashed_password)
    return account.id, users_contracts.User.model_validate(account)


def update_password_hash(session: Session, user_id: int, new_hash: str) -> None:
    """Update account credentials within the caller's transaction."""
    UserRepository(session).update_password_hash(user_id=user_id, new_hash=new_hash)


def lock_account(session: Session, user_id: int) -> None:
    """Serialize account-owned mutations within the caller's transaction."""
    UserRepository(session).lock_profile(user_id)


async def lock_account_async(session: AsyncSession, user_id: int) -> None:
    """Acquire the existing account lock within the async transaction."""
    await AsyncUserRepository(session).lock_profile(user_id)


@dataclass(frozen=True, slots=True)
class AccountSnapshot:
    id: int
    is_active: bool
    is_youth: bool
    username: str | None


def _snapshot(account: User | None) -> AccountSnapshot | None:
    if account is None:
        return None
    return AccountSnapshot(
        id=account.id,
        is_active=bool(account.is_active),
        is_youth=bool(account.is_youth),
        username=account.profile.username if account.profile else None,
    )


def get_account(session: Session, user_id: int) -> AccountSnapshot | None:
    return _snapshot(UserRepository(session).get(user_id))


def find_account_by_username(session: Session, username: str) -> AccountSnapshot | None:
    return _snapshot(UserRepository(session).get_by_username(username))


def get_accounts(session: Session, user_ids: set[int]) -> dict[int, AccountSnapshot]:
    if not user_ids:
        return {}
    rows = session.execute(
        select(User.id, User.is_active, User.is_youth, Profile.username)
        .outerjoin(Profile, Profile.user_id == User.id)
        .where(User.id.in_(user_ids))
    )
    return {
        user_id: AccountSnapshot(user_id, bool(active), bool(youth), username)
        for user_id, active, youth, username in rows
    }


def get_public_profiles(
    session: Session, user_ids: set[int], *, adults_only: bool = False
) -> dict[int, users_contracts.UserPublic]:
    if not user_ids:
        return {}
    statement = (
        select(User.id, Profile.username, Profile.marker_emoji, Profile.skate_cred)
        .join(Profile, Profile.user_id == User.id)
        .where(User.id.in_(user_ids))
    )
    if adults_only:
        statement = statement.where(User.is_youth.is_(False))
    rows = session.execute(statement)
    return {
        user_id: users_contracts.UserPublic(
            id=user_id,
            profile=users_contracts.PublicProfile(
                username=username, marker_emoji=emoji, skate_cred=cred
            ),
        )
        for user_id, username, emoji, cred in rows
    }


def is_administrator(session: Session, user_id: int) -> bool:
    return session.scalar(select(User.is_superuser).where(User.id == user_id)) is True


def adult_account_ids(session: Session, user_ids: set[int]) -> set[int]:
    if not user_ids:
        return set()
    return set(
        session.scalars(
            select(User.id).where(User.id.in_(user_ids), User.is_youth.is_not(True))
        )
    )


@dataclass(frozen=True, slots=True)
class ParkProfileSnapshot:
    last_submission_timestamp: datetime | None
    submission_count_today: int
    last_check_in_id: int | None
    last_check_in_uuid: UUID | None
    check_in_cooldown_until: datetime | None = None


def lock_park_profile(session: Session, user_id: int) -> ParkProfileSnapshot:
    profile = UserRepository(session).lock_profile(user_id)
    return ParkProfileSnapshot(
        profile.last_submission_timestamp,
        profile.submission_count_today or 0,
        profile.last_check_in_id,
        profile.last_check_in_uuid,
    )


def record_park_submission(session: Session, user_id: int, now: datetime) -> None:
    # The caller must already hold the account profile lock.
    profile = session.scalars(select(Profile).where(Profile.user_id == user_id)).one()
    previous = profile.last_submission_timestamp
    if previous is not None and previous.tzinfo is not None:
        previous = previous.astimezone(UTC)
    if previous is not None and previous.date() == now.date():
        profile.submission_count_today = (profile.submission_count_today or 0) + 1
    else:
        profile.submission_count_today = 1
    profile.last_submission_timestamp = now
    session.flush()


def record_park_check_in(session: Session, user_id: int, check_in_id: int, check_in_uuid: UUID) -> None:
    # The caller must already hold the account profile lock.
    profile = session.scalars(select(Profile).where(Profile.user_id == user_id)).one()
    profile.last_check_in_id = check_in_id
    profile.last_check_in_uuid = check_in_uuid
    profile.check_in_cooldown_until = None
    profile.skate_cred = (profile.skate_cred or 0) + 10
    profile.level = max(profile.level or 1, 1 + profile.skate_cred // 100)
    session.flush()


async def lock_park_profile_async(
    session: AsyncSession, user_id: int
) -> ParkProfileSnapshot:
    profile = await AsyncUserRepository(session).lock_profile(user_id)
    return ParkProfileSnapshot(
        profile.last_submission_timestamp,
        profile.submission_count_today or 0,
        profile.last_check_in_id,
        profile.last_check_in_uuid,
        profile.check_in_cooldown_until,
    )


async def record_park_submission_async(
    session: AsyncSession, user_id: int, now: datetime
) -> None:
    # The caller must already hold the account profile lock.
    profile = (await session.scalars(
        select(Profile).where(Profile.user_id == user_id)
    )).one()
    previous = profile.last_submission_timestamp
    if previous is not None and previous.tzinfo is not None:
        previous = previous.astimezone(UTC)
    if previous is not None and previous.date() == now.date():
        profile.submission_count_today = (profile.submission_count_today or 0) + 1
    else:
        profile.submission_count_today = 1
    profile.last_submission_timestamp = now
    await session.flush()


async def record_park_check_in_async(
    session: AsyncSession, user_id: int, check_in_id: int, check_in_uuid: UUID
) -> None:
    # The caller must already hold the account profile lock.
    profile = (await session.scalars(
        select(Profile).where(Profile.user_id == user_id)
    )).one()
    profile.last_check_in_id = check_in_id
    profile.last_check_in_uuid = check_in_uuid
    profile.check_in_cooldown_until = None
    profile.skate_cred = (profile.skate_cred or 0) + 10
    profile.level = max(profile.level or 1, 1 + profile.skate_cred // 100)
    await session.flush()


def purge_expired_check_in_cooldowns(session: Session, cutoff: datetime) -> None:
    session.execute(update(Profile).where(
        Profile.check_in_cooldown_until <= cutoff,
    ).values(check_in_cooldown_until=None))


async def reconcile_removed_check_in_async(
    session: AsyncSession, user_id: int, latest_id: int | None,
    latest_uuid: UUID | None, cooldown_until: datetime | None,
) -> None:
    """Reverse one visit award while holding the existing account profile lock."""
    profile = (await session.scalars(select(Profile).where(Profile.user_id == user_id))).one()
    profile.last_check_in_id = latest_id
    profile.last_check_in_uuid = latest_uuid
    profile.check_in_cooldown_until = cooldown_until
    profile.skate_cred = max(0, (profile.skate_cred or 0) - 10)
    profile.level = 1 + profile.skate_cred // 100
    # Clear the removed check-in foreign key before its row is deleted.
    await session.flush()


async def get_account_async(
    session: AsyncSession, user_id: int
) -> AccountSnapshot | None:
    result = await session.execute(
        select(User.id, User.is_active, User.is_youth, Profile.username)
        .select_from(User)
        .outerjoin(Profile, Profile.user_id == User.id)
        .where(User.id == user_id)
    )
    row = result.one_or_none()
    return AccountSnapshot(row.id, bool(row.is_active), bool(row.is_youth), row.username) if row is not None else None


async def find_account_by_username_async(
    session: AsyncSession, username: str
) -> AccountSnapshot | None:
    result = await session.execute(
        select(User.id, User.is_active, User.is_youth, Profile.username)
        .select_from(User)
        .join(Profile, Profile.user_id == User.id)
        .where(func.lower(Profile.username) == username.lower())
    )
    row = result.one_or_none()
    return AccountSnapshot(row.id, bool(row.is_active), bool(row.is_youth), row.username) if row is not None else None


async def get_public_profiles_async(
    session: AsyncSession, user_ids: set[int], *, adults_only: bool = False
) -> dict[int, users_contracts.UserPublic]:
    if not user_ids:
        return {}
    statement = (
        select(User.id, Profile.username, Profile.marker_emoji, Profile.skate_cred)
        .join(Profile, Profile.user_id == User.id)
        .where(User.id.in_(user_ids))
    )
    if adults_only:
        statement = statement.where(User.is_youth.is_(False))
    rows = await session.execute(statement)
    return {
        user_id: users_contracts.UserPublic(
            id=user_id,
            profile=users_contracts.PublicProfile(
                username=username, marker_emoji=emoji, skate_cred=cred
            ),
        )
        for user_id, username, emoji, cred in rows
    }


async def adult_account_ids_async(
    session: AsyncSession, user_ids: set[int]
) -> set[int]:
    if not user_ids:
        return set()
    return set(await session.scalars(
        select(User.id).where(User.id.in_(user_ids), User.is_youth.is_not(True))
    ))


async def lock_profile_row_async(session: AsyncSession, user_id: int) -> None:
    await session.execute(
        update(Profile)
        .where(Profile.user_id == user_id)
        .values(user_id=Profile.user_id)
        .execution_options(synchronize_session=False)
    )


def lock_profile_row(session: Session, user_id: int) -> None:
    """Preserve the existing write-lock mechanism without returning an ORM object."""
    session.execute(
        update(Profile)
        .where(Profile.user_id == user_id)
        .values(user_id=Profile.user_id)
        .execution_options(synchronize_session=False)
    )
