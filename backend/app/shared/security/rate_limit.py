"""Opt-in shared rate limits for authentication endpoints."""

from functools import lru_cache
from hmac import digest
from os import environ

from fastapi import HTTPException

from app.config import settings, shared_auth_limits_enabled
from app.shared.redis_client import create_redis_client
from app.shared.security.attempt_budget import AttemptBudget

_CHECK = """
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local member, window, limit, capacity = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
local function wait_for(expiry)
    return math.max(1, math.ceil((expiry - now) / 1000))
end
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local expiry = redis.call('ZSCORE', KEYS[1], member)
if not expiry and redis.call('ZCARD', KEYS[1]) >= capacity then
    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    return wait_for(tonumber(oldest[2]))
end
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
local count = redis.call('ZCARD', KEYS[2])
if expiry and count == 0 then
    return wait_for(tonumber(expiry))
end
if count >= limit then
    local oldest = redis.call('ZRANGE', KEYS[2], 0, 0, 'WITHSCORES')
    return wait_for(tonumber(oldest[2]))
end
local deadline = now + window
local ordinal = redis.call('ZCOUNT', KEYS[2], deadline, deadline)
redis.call('ZADD', KEYS[2], deadline, t[1] .. ':' .. math.floor(tonumber(t[2]) / 1000) .. ':' .. ordinal)
redis.call('ZADD', KEYS[1], 'GT', deadline, member)
redis.call('PEXPIRE', KEYS[1], window + 1000)
redis.call('PEXPIRE', KEYS[2], window + 1000)
return 0
"""


@lru_cache(maxsize=1)
def _redis_client():
    return create_redis_client(timeout=1, max_connections=32)


class SharedAuthBudget:
    def __init__(self, label: str, attempts: int, seconds: int, capacity: int):
        self.prefix = f"skaters:auth-limit:v2:{{{label}}}"
        self.attempts = attempts
        self.seconds = seconds
        self.capacity = capacity

    def check(self, key: str | int) -> None:
        from redis.exceptions import RedisError

        member = digest(
            settings.secret_key.encode(), f"{self.prefix}:{key}".encode(), "sha256"
        ).hex()
        try:
            retry = int(
                _redis_client().eval(
                    _CHECK,
                    2,
                    self.prefix + ":expiry",
                    f"{self.prefix}:attempts:{member}",
                    member,
                    self.seconds * 1000,
                    self.attempts,
                    self.capacity,
                )
            )
        except (RedisError, ValueError):
            raise HTTPException(
                status_code=503,
                detail="Authentication temporarily unavailable",
                headers={"Retry-After": "5"},
            ) from None
        if retry:
            raise HTTPException(
                status_code=429,
                detail="Too many attempts. Try again later.",
                headers={"Retry-After": str(retry)},
            )


def shared_auth_limits_ready() -> bool:
    """Check Redis availability when shared authentication limits are required."""
    from redis.exceptions import RedisError

    try:
        if not shared_auth_limits_enabled(cookie_secure=settings.cookie_secure):
            return True
        return bool(_redis_client().ping())
    except (RedisError, ValueError):
        return False


def auth_attempt_budget(
    label: str,
    attempts: int,
    seconds: int,
    *,
    capacity: int = 20_000,
) -> AttemptBudget | SharedAuthBudget:
    if shared_auth_limits_enabled(cookie_secure=settings.cookie_secure):
        return SharedAuthBudget(label, attempts, seconds, capacity)
    return AttemptBudget(attempts, seconds, capacity=capacity)
