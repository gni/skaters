"""Request-scoped asynchronous database sessions."""

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.shared.db.async_session import AsyncSessionLocal


async def get_async_session() -> AsyncIterator[AsyncSession]:
    async with AsyncSessionLocal() as session:
        yield session


AsyncRequestSession = Annotated[AsyncSession, Depends(get_async_session)]
