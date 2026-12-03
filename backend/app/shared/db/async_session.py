"""Asynchronous persistence infrastructure for migrated use cases."""

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.shared.db.session import _create_bounded_engine


url = settings.sqlalchemy_url
if url.get_backend_name() == "sqlite":
    url = url.set(drivername="sqlite+aiosqlite")

async_engine = _create_bounded_engine(
    url,
    engine_factory=create_async_engine,
    pool_size_setting="SKATERS_ASYNC_DB_POOL_SIZE",
    pool_size_default="3",
    hide_parameters=True,
    pool_pre_ping=True,
)

AsyncSessionLocal = async_sessionmaker(
    bind=async_engine,
    autoflush=False,
    expire_on_commit=False,
)
