from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.users.contracts as users_contracts
from app.modules.auth.public import Principal
from app.modules.users.repo import AsyncUserRepository


async def update_current_user_profile(
    profile_in: users_contracts.ProfileUpdate,
    current_user: Principal,
    session: AsyncSession,
) -> users_contracts.Profile:
    try:
        profile = await AsyncUserRepository(session).update_profile_by_id(
            current_user.id, profile_in
        )
        updated_profile = users_contracts.Profile.model_validate(profile)
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(status_code=409, detail="Username already taken") from exc
    return updated_profile
