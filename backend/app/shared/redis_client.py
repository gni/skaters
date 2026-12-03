from __future__ import annotations

import os
from pathlib import Path
from typing import TYPE_CHECKING

from app.config import redis_password
from app.shared.security.internal_tls import internal_context

if TYPE_CHECKING:
    from redis import Redis
    from redis.asyncio import Redis as AsyncRedis


_CERTIFICATES = Path("/run/skaters-redis-client")


def _tls_required() -> bool:
    mode = os.environ.get("SKATERS_REDIS_TLS", "disabled")
    if mode not in {"disabled", "required"}:
        raise RuntimeError("Invalid Redis TLS policy")
    return mode == "required"


def create_redis_client(*, timeout: float, max_connections: int) -> Redis:
    from redis import Redis
    from redis.backoff import NoBackoff
    from redis.connection import Connection, ConnectionPool
    from redis.retry import Retry

    options = dict(host="redis", password=redis_password(), socket_connect_timeout=timeout,
                   socket_timeout=timeout, retry=Retry(NoBackoff(), 0), max_connections=max_connections)
    if not _tls_required():
        return Redis(**options)

    context = internal_context(_CERTIFICATES, server=False)

    class PrivateConnection(Connection):
        def _connect(self):
            raw = super()._connect()
            try:
                raw.settimeout(self.socket_connect_timeout)
                wrapped = context.wrap_socket(raw, server_hostname=self.host)
                wrapped.settimeout(self.socket_timeout)
                return wrapped
            except BaseException:
                raw.close()
                raise

    return Redis.from_pool(ConnectionPool(connection_class=PrivateConnection, **options))


def create_async_redis_client(*, timeout: float, max_connections: int) -> AsyncRedis:
    from redis.asyncio import Redis
    from redis.asyncio.connection import Connection, ConnectionPool
    from redis.backoff import NoBackoff
    from redis.asyncio.retry import Retry

    options = dict(host="redis", password=redis_password(), socket_connect_timeout=timeout,
                   socket_timeout=timeout, retry=Retry(NoBackoff(), 0), max_connections=max_connections)
    if not _tls_required():
        return Redis(**options)

    context = internal_context(_CERTIFICATES, server=False)

    class PrivateConnection(Connection):
        def _connection_arguments(self):
            return {**super()._connection_arguments(), "ssl": context, "server_hostname": self.host}

    return Redis.from_pool(ConnectionPool(connection_class=PrivateConnection, **options))
