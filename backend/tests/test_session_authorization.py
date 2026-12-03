"""Session authorization snapshots and conditional refresh eligibility."""

import unittest
from dataclasses import FrozenInstanceError
from datetime import UTC, datetime
from uuid import uuid4
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import Session


class SessionAuthorizationTests(unittest.TestCase):
    def test_session_snapshot_and_refresh_eligibility(self):
        from app.config import settings
        from app.integrations.auth_accounts import read_session_account, refresh_account_eligibility
        from app.modules.auth.models import AuthSession

        engine = create_engine('sqlite:///:memory:', execution_options={
            'schema_translate_map': {'users': None, 'auth': None},
        })
        owner = uuid4()
        now = datetime(2030, 1, 1, tzinfo=UTC)
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql('CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32), email TEXT, is_active BOOLEAN, is_superuser BOOLEAN, is_youth BOOLEAN, email_verified_at DATETIME)')
                connection.exec_driver_sql('CREATE TABLE profiles (id INTEGER PRIMARY KEY, user_id INTEGER UNIQUE, username TEXT, full_name TEXT, country_code TEXT, marker_emoji TEXT, skate_cred INTEGER, level INTEGER)')
                connection.exec_driver_sql('CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id INTEGER, user_uuid CHAR(32), expires_at DATETIME, admin_mfa_verified BOOLEAN, refresh_token_hash TEXT)')
                connection.exec_driver_sql("INSERT INTO users VALUES (1, ?, 'synthetic@example.invalid', 1, 0, 0, NULL)", (owner.hex,))
                connection.exec_driver_sql("INSERT INTO profiles VALUES (1, 1, 'synthetic', NULL, 'FR', NULL, 10, 1)")
                connection.exec_driver_sql("INSERT INTO auth_sessions VALUES ('session', 1, ?, '2030-01-02 00:00:00', 0, 'old')", (owner.hex,))
            with Session(engine) as session:
                def read():
                    return read_session_account(session, 1, 'session', now)

                def change(sql, params=()):
                    session.connection().exec_driver_sql(sql, params)

                def refresh_allowed():
                    table = AuthSession.__table__
                    result = session.execute(table.update().where(
                        table.c.id == 'session', refresh_account_eligibility(),
                    ).values(refresh_token_hash='replacement'))
                    return result.rowcount == 1

                account = read()
                self.assertIsNotNone(account)
                self.assertEqual(account.stable_id, owner)
                from app.modules.auth.public import _principal
                principal = _principal(account)
                self.assertEqual(principal.id, account.id)
                self.assertEqual(principal.stable_id, owner)
                self.assertEqual(principal.username, 'synthetic')
                self.assertEqual(account.profile.username, 'synthetic')
                self.assertFalse(hasattr(account, 'hashed_password'))
                self.assertIsNone(account.email_verified_at)
                change("UPDATE users SET email_verified_at = '2029-12-31 00:00:00'")
                self.assertIsNotNone(read().email_verified_at)
                with self.assertRaises(FrozenInstanceError):
                    account.is_superuser = True
                self.assertTrue(refresh_allowed())
                self.assertIsNone(read_session_account(session, 2, 'session', now))
                self.assertIsNone(read_session_account(session, 1, 'missing', now))
                self.assertIsNone(read_session_account(session, 1, 'session', datetime(2030, 1, 3, tzinfo=UTC)))
                change('UPDATE auth_sessions SET user_uuid = ?', (uuid4().hex,))
                self.assertIsNone(read())
                self.assertFalse(refresh_allowed())
                change('UPDATE auth_sessions SET user_uuid = ?', (owner.hex,))
                change('UPDATE users SET is_superuser = 1')
                self.assertIsNone(read())
                self.assertFalse(refresh_allowed())
                change('UPDATE auth_sessions SET admin_mfa_verified = 1')
                # An MFA-verified administrator must still be rejected on the public surface.
                self.assertIsNone(read())
                self.assertFalse(refresh_allowed())
                with patch.object(settings, 'skaters_service_surface', 'private'):
                    self.assertTrue(read().is_superuser)
                    self.assertTrue(refresh_allowed())
                    change('UPDATE auth_sessions SET admin_mfa_verified = 0')
                    self.assertIsNone(read())
                    self.assertFalse(refresh_allowed())
                    change('UPDATE auth_sessions SET admin_mfa_verified = 1')
                    change('UPDATE users SET is_superuser = 0')
                    self.assertIsNone(read())
                    self.assertFalse(refresh_allowed())
                    change('UPDATE users SET is_superuser = 1')
                    change('UPDATE users SET is_active = 0')
                    self.assertIsNone(read())
                    self.assertFalse(refresh_allowed())
                session.rollback()
        finally:
            engine.dispose()
