"""Authenticated encryption of private GPS history, bound to its owner and row."""

import json
import os
import re
from functools import lru_cache
from pathlib import Path
from uuid import UUID

from app.shared.security.aead import Aes256Cipher

_MAX_PAYLOAD = 1024 * 1024


def encryption_mode() -> str:
    mode = os.environ.get("SKATERS_RIDE_ENCRYPTION", "disabled")
    if mode not in {"disabled", "migrate", "required"}:
        raise RuntimeError("Invalid ride encryption policy")
    return mode


@lru_cache(maxsize=2)
def _key(path: str) -> bytes:
    if not path or not Path(path).is_absolute():
        raise RuntimeError("An absolute ride encryption key path is required")
    with Path(path).open("rb") as source:
        encoded = source.read(67)
    if not re.fullmatch(rb"[0-9a-f]{64}\n?", encoded):
        raise RuntimeError("Invalid ride encryption key format")
    return bytes.fromhex(encoded.decode("ascii").strip())


def _cipher(owner: UUID, ride_id: int) -> Aes256Cipher:
    if not isinstance(owner, UUID) or not isinstance(ride_id, int) or ride_id <= 0:
        raise RuntimeError("Missing authenticated ride identity")
    key = _key(os.environ.get("SKATERS_RIDE_DATA_KEY_FILE", ""))
    context = b"private-ride-path:" + owner.bytes + ride_id.to_bytes(8, "big")
    return Aes256Cipher(key, context=context)


def is_encrypted(value) -> bool:
    return isinstance(value, dict) and set(value) == {"encrypted_path_v1"} and isinstance(value["encrypted_path_v1"], str)


def encrypt_path(value, owner: UUID, ride_id: int):
    if not isinstance(value, (list, tuple)):
        raise ValueError("Invalid ride path")
    if encryption_mode() == "disabled":
        return value
    payload = json.dumps(value, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(payload) > _MAX_PAYLOAD:
        raise ValueError("Ride path exceeds encryption limit")
    ciphertext = _cipher(owner, ride_id).encrypt(payload).decode("ascii")
    return {"encrypted_path_v1": ciphertext}


def decrypt_path(value, owner: UUID, ride_id: int):
    mode = encryption_mode()
    if isinstance(value, list):
        if mode == "required":
            raise RuntimeError("Unmigrated private ride path")
        return value
    if not is_encrypted(value) or mode == "disabled":
        raise RuntimeError("Invalid or unavailable private ride encryption")
    token = value["encrypted_path_v1"]
    if not token.isascii() or len(token) > 2 * _MAX_PAYLOAD:
        raise RuntimeError("Invalid encrypted ride path")
    plaintext = _cipher(owner, ride_id).decrypt(token.encode("ascii"))
    if len(plaintext) > _MAX_PAYLOAD:
        raise RuntimeError("Invalid decrypted ride path size")
    decoded = json.loads(plaintext)
    if not isinstance(decoded, list):
        raise RuntimeError("Invalid decrypted ride path")
    return decoded


def validate_configuration() -> None:
    if encryption_mode() != "disabled":
        _key(os.environ.get("SKATERS_RIDE_DATA_KEY_FILE", ""))
