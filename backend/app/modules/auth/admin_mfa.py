from base64 import urlsafe_b64decode, urlsafe_b64encode
from hmac import compare_digest, digest
from time import time

from cryptography.fernet import InvalidToken
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.config import admin_mfa_key, other_application_secrets
from app.modules.auth.mfa_envelope import open_enrollment, seal
from app.modules.auth.models import AdminMfa
from app.modules.users.public import get_active_account_uuid, get_active_account_uuid_async
from app.shared.security.aead import Aes256Cipher

STEP_SECONDS = 30
SECRET_BYTES = 20


class AdminMfaConfigurationError(RuntimeError):
    pass


def _cipher(name: str = "SKATERS_ADMIN_MFA_KEY") -> Aes256Cipher:
    key = admin_mfa_key(name)
    try:
        encoded = key.encode("ascii")
        raw_key = urlsafe_b64decode(encoded)
        if len(raw_key) != 32 or urlsafe_b64encode(raw_key) != encoded:
            raise ValueError("Invalid encryption key")
        cipher = Aes256Cipher(raw_key, context=b"admin-mfa-wrapping", allow_legacy=True)
    except (ValueError, TypeError):
        raise AdminMfaConfigurationError(f"{name} must be a URL-safe base64-encoded 32-byte key") from None
    for other in other_application_secrets():
        if other in (key, raw_key.hex()):
            raise AdminMfaConfigurationError(
                f"{name} must be separate from other application secrets"
            )
    return cipher


def _previous_cipher() -> Aes256Cipher | None:
    previous_name = "SKATERS_PREVIOUS_ADMIN_MFA_KEY"
    previous_key = admin_mfa_key(previous_name)
    if not previous_key:
        return None
    previous = _cipher(previous_name)
    if urlsafe_b64decode(previous_key) == urlsafe_b64decode(
        admin_mfa_key()
    ):
        raise AdminMfaConfigurationError(
            "Current and previous admin MFA keys must be distinct"
        )
    return previous


def _binding(user_id: int) -> bytes:
    return f"skaters:admin-mfa:v1:{user_id}:".encode("ascii")


def encrypt_secret(user_id: int, secret: bytes) -> str:
    if len(secret) != SECRET_BYTES:
        raise ValueError("Invalid authenticator secret length")
    return seal(_binding(user_id) + secret, _cipher())


def _totp(secret: bytes, step: int) -> str:
    value = digest(secret, step.to_bytes(8, "big"), "sha1")
    offset = value[-1] & 15
    number = int.from_bytes(value[offset : offset + 4], "big") & 0x7FFFFFFF
    return f"{number % 1_000_000:06d}"


def matching_step(
    secret: bytes, code: str, *, timestamp: float | None = None
) -> int | None:
    if len(code) != 6 or not code.isascii() or not code.isdigit():
        return None
    current = int(time() if timestamp is None else timestamp) // STEP_SECONDS
    steps = range(max(0, current - 1), current + 2)
    matches = [step for step in steps if compare_digest(_totp(secret, step), code)]
    return max(matches, default=None)


def _read_enrollment(encrypted: str) -> tuple[bytes, str | None]:
    current = _cipher()
    try:
        return open_enrollment(encrypted, current)
    except InvalidToken:
        previous = _previous_cipher()
        if previous is None:
            raise
        return open_enrollment(encrypted, current, previous)


async def consume_code_async(user_id: int, code: str | None, session: AsyncSession) -> bool:
    if code is None:
        return False
    owner_uuid = await get_active_account_uuid_async(session, user_id)
    if owner_uuid is None:
        return False
    table = AdminMfa.__table__
    encrypted = await session.scalar(
        select(table.c.encrypted_secret).where(table.c.user_id == user_id, table.c.user_uuid == owner_uuid)
    )
    if encrypted is None:
        return False
    try:
        plaintext, replacement = _read_enrollment(encrypted)
    except InvalidToken:
        return False
    binding = _binding(user_id)
    if (
        not plaintext.startswith(binding)
        or len(plaintext) != len(binding) + SECRET_BYTES
    ):
        return False
    step = matching_step(plaintext[len(binding):], code)
    if step is None:
        return False
    result = await session.execute(
        table.update()
        .where(
            table.c.user_id == user_id,
            table.c.user_uuid == owner_uuid,
            table.c.encrypted_secret == encrypted,
            table.c.last_used_step < step,
        )
        .values(
            last_used_step=step,
            encrypted_secret=replacement if replacement is not None else encrypted,
        )
    )
    return result.rowcount == 1


def consume_code(user_id: int, code: str | None, session: Session) -> bool:
    if code is None:
        return False
    owner_uuid = get_active_account_uuid(session, user_id)
    if owner_uuid is None:
        return False
    table = AdminMfa.__table__
    encrypted = session.scalar(
        select(table.c.encrypted_secret).where(table.c.user_id == user_id, table.c.user_uuid == owner_uuid)
    )
    if encrypted is None:
        return False
    try:
        plaintext, replacement = _read_enrollment(encrypted)
    except InvalidToken:
        return False
    binding = _binding(user_id)
    if (
        not plaintext.startswith(binding)
        or len(plaintext) != len(binding) + SECRET_BYTES
    ):
        return False
    step = matching_step(plaintext[len(binding) :], code)
    if step is None:
        return False
    result = session.execute(
        table.update()
        .where(
            table.c.user_id == user_id,
            table.c.user_uuid == owner_uuid,
            table.c.encrypted_secret == encrypted,
            table.c.last_used_step < step,
        )
        .values(
            last_used_step=step,
            encrypted_secret=replacement if replacement is not None else encrypted,
        )
    )
    return result.rowcount == 1
