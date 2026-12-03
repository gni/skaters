"""Verify MFA account ownership and one-time code consumption."""

import unittest
from secrets import token_bytes
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


class AdminMfaUUIDTests(unittest.IsolatedAsyncioTestCase):
    async def test_mfa_uuid_ownership_and_replay(self):
        import app.models
        from app.modules.auth import admin_mfa

        engine = create_async_engine(
            "sqlite+aiosqlite:///:memory:",
            execution_options={"schema_translate_map": {"users": None, "auth": None}},
        )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        owner, other = uuid4(), uuid4()
        secret = token_bytes(admin_mfa.SECRET_BYTES)
        encrypted = admin_mfa.encrypt_secret(1, secret)
        timestamp = 1_800_000_000
        step = timestamp // admin_mfa.STEP_SECONDS
        code = admin_mfa._totp(secret, step)
        try:
            async with engine.begin() as connection:
                await connection.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32) NOT NULL, is_active BOOLEAN NOT NULL)")
                await connection.exec_driver_sql("CREATE TABLE admin_mfa (user_id INTEGER PRIMARY KEY, user_uuid CHAR(32) NOT NULL, encrypted_secret TEXT NOT NULL, last_used_step INTEGER NOT NULL)")
                await connection.exec_driver_sql("INSERT INTO users VALUES (1, ?, 1)", (owner.hex,))
                await connection.exec_driver_sql("INSERT INTO admin_mfa VALUES (1, ?, ?, -1)", (other.hex, encrypted))

            with patch.object(admin_mfa, "time", return_value=timestamp):
                async with sessions.begin() as session:
                    self.assertFalse(await admin_mfa.consume_code_async(1, code, session))
                async with engine.begin() as connection:
                    await connection.exec_driver_sql("UPDATE admin_mfa SET user_uuid = ?", (owner.hex,))
                async with sessions.begin() as session:
                    self.assertTrue(await admin_mfa.consume_code_async(1, code, session))
                async with sessions.begin() as session:
                    self.assertFalse(await admin_mfa.consume_code_async(1, code, session))
                async with engine.begin() as connection:
                    await connection.exec_driver_sql("UPDATE users SET is_active = 0")
                with patch.object(admin_mfa, "time", return_value=timestamp + admin_mfa.STEP_SECONDS):
                    next_code = admin_mfa._totp(secret, step + 1)
                    async with sessions.begin() as session:
                        self.assertFalse(await admin_mfa.consume_code_async(1, next_code, session))
        finally:
            await engine.dispose()
