from contextlib import contextmanager
from secrets import token_bytes
from threading import BoundedSemaphore

from cryptography.exceptions import InvalidKey
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id
from fastapi import HTTPException, status
from passlib.context import CryptContext

ARGON2_MEMORY_KIB = 19 * 1024
ARGON2_ITERATIONS = 2
ARGON2_LANES = 1
ARGON2_PREFIX = (
    f"$argon2id$v=19$m={ARGON2_MEMORY_KIB},t={ARGON2_ITERATIONS},p={ARGON2_LANES}$"
)
_password_work_slots = BoundedSemaphore(3)
_legacy_password_context = CryptContext(schemes=["pbkdf2_sha256"])


def _is_bcrypt_hash(hash_str: str) -> bool:
    return hash_str.startswith(("$2a$", "$2b$", "$2y$", "$2x$"))


def _bcrypt_verify(plain_password: str, hashed_password: str) -> bool:
    try:
        import bcrypt
    except Exception:  # noqa: BLE001 - unavailable bcrypt must fail authentication closed
        return False
    try:
        password_bytes = plain_password.encode("utf-8")
        if len(password_bytes) > 72:
            return False
        return bcrypt.checkpw(password_bytes, hashed_password.encode("utf-8"))
    except Exception:  # noqa: BLE001 - invalid legacy hashes must fail authentication closed
        return False


@contextmanager
def _password_work_slot():
    if not _password_work_slots.acquire(blocking=False):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Password service is busy. Try again shortly.",
            headers={"Retry-After": "1"},
        )
    try:
        yield
    finally:
        _password_work_slots.release()


def verify_password(plain_password: str, hashed_password: str) -> bool:
    if not hashed_password:
        return False
    with _password_work_slot():
        if _is_bcrypt_hash(hashed_password):
            return _bcrypt_verify(plain_password, hashed_password)
        if hashed_password.startswith("$argon2id$"):
            try:
                Argon2id.verify_phc_encoded(plain_password.encode("utf-8"), hashed_password)
            except InvalidKey:
                return False
            return True
        try:
            matches = _legacy_password_context.verify(plain_password, hashed_password)
        except (TypeError, ValueError):
            matches = False
        if not matches and hashed_password.startswith("$pbkdf2-sha256$"):
            _derive_password_hash(plain_password)
        return matches


def password_needs_rehash(hashed_password: str) -> bool:
    return not hashed_password.startswith(ARGON2_PREFIX)


def _derive_password_hash(password: str) -> str:
    kdf = Argon2id(
        salt=token_bytes(16),
        length=32,
        iterations=ARGON2_ITERATIONS,
        lanes=ARGON2_LANES,
        memory_cost=ARGON2_MEMORY_KIB,
    )
    return kdf.derive_phc_encoded(password.encode("utf-8"))


def get_password_hash(password: str) -> str:
    with _password_work_slot():
        return _derive_password_hash(password)
