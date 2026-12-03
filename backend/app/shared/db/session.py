from uuid import uuid4

from sqlalchemy import create_engine, event
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.orm import sessionmaker

from app.config import positive_environment_int, settings
from app.shared.db.base import SQLITE_SCHEMA_MAP
from app.shared.search_text import normalize_search_text

url = settings.sqlalchemy_url
connect_args = (
    {"check_same_thread": False} if url.get_backend_name() == "sqlite" else {}
)


def _create_bounded_engine(
    url, *, engine_factory=create_engine,
    pool_size_setting="SKATERS_DB_POOL_SIZE",
    pool_size_default="2", **options,
):
    from sqlalchemy.engine import make_url

    if make_url(url).get_backend_name() == "postgresql":
        options.update(
            pool_size=positive_environment_int(pool_size_setting, pool_size_default),
            max_overflow=0,
            pool_timeout=positive_environment_int("SKATERS_DB_POOL_TIMEOUT_SECONDS", "5"),
        )
    backend = make_url(url).get_backend_name()
    if backend == "sqlite":
        options["execution_options"] = {"schema_translate_map": SQLITE_SCHEMA_MAP}

    engine = engine_factory(url, **options)

    if backend == "sqlite":
        event_target = engine.sync_engine if isinstance(engine, AsyncEngine) else engine

        @event.listens_for(event_target, "connect")
        def register_sqlite_functions(connection, _record):
            connection.create_function(
                "gen_random_uuid", 0, lambda: str(uuid4())
            )
            connection.create_function(
                'normalize_park_search', 1, normalize_search_text, deterministic=True
            )

    return engine


engine = _create_bounded_engine(
    url, connect_args=connect_args, hide_parameters=True, pool_pre_ping=True
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
