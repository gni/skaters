from __future__ import annotations

from typing import TYPE_CHECKING

from app.config import redis_password

if TYPE_CHECKING:
    from redis import Redis
    from redis.asyncio import Redis as AsyncRedis


def create_redis_client(*, timeout: float, max_connections: int) -> Redis:
    from redis import Redis
    from redis.backoff import NoBackoff
    from redis.retry import Retry

    password = redis_password()

    return Redis(
        host="redis",
        password=password,
        socket_connect_timeout=timeout,
        socket_timeout=timeout,
        retry=Retry(NoBackoff(), 0),
        max_connections=max_connections,
    )


def create_async_redis_client(*, timeout: float, max_connections: int) -> AsyncRedis:
    from redis.asyncio import Redis
    from redis.backoff import NoBackoff
    from redis.asyncio.retry import Retry

    return Redis(
        host="redis",
        password=redis_password(),
        socket_connect_timeout=timeout,
        socket_timeout=timeout,
        retry=Retry(NoBackoff(), 0),
        max_connections=max_connections,
    )
