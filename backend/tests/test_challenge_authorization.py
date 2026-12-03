"""Regression for atomic challenge and account eligibility."""

import unittest
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import Session


class ChallengeAuthorizationTests(unittest.TestCase):
    def test_email_change_delivery_requires_original_address_and_live_owning_session(self):
        import app.models
        from app.integrations.challenge_authorization import challenge_delivery_authorized
        from app.modules.auth.models import EmailChangeChallenge

        engine = create_engine('sqlite:///:memory:', execution_options={
            'schema_translate_map': {'users': None, 'auth': None},
        })
        owner = uuid4().hex
        original = 'old@example.invalid'
        recipient = 'new@example.invalid'
        now = datetime(2030, 1, 1, tzinfo=UTC)
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql('CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32), email TEXT, is_active BOOLEAN, is_superuser BOOLEAN)')
                connection.exec_driver_sql('INSERT INTO users VALUES (1, ?, ?, 1, 0)', (owner, original))
                connection.exec_driver_sql('CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id INTEGER, user_uuid CHAR(32), expires_at DATETIME)')
                connection.exec_driver_sql("INSERT INTO auth_sessions VALUES ('session-a', 1, ?, '2030-01-02 00:00:00')", (owner,))
                connection.exec_driver_sql('CREATE TABLE email_change_challenges (user_id INTEGER PRIMARY KEY, user_uuid CHAR(32), session_id TEXT, original_email TEXT, email TEXT, token_digest TEXT, expires_at DATETIME, delivery_attempts INTEGER)')
                connection.exec_driver_sql("INSERT INTO email_change_challenges VALUES (1, ?, 'session-a', ?, ?, 'synthetic-digest', '2030-01-02 00:00:00', 2)", (owner, original, recipient))
            with Session(engine) as session:
                def allowed(**changes):
                    options = dict(digest='synthetic-digest', recipient=recipient, now=now, attempts=2, email_change=True)
                    options.update(changes)
                    return challenge_delivery_authorized(session, EmailChangeChallenge.__table__, **options)
                self.assertTrue(allowed())
                self.assertFalse(allowed(recipient=original))
                self.assertFalse(allowed(attempts=1))
                self.assertFalse(allowed(now=datetime(2030, 1, 3, tzinfo=UTC)))
                change = session.connection().exec_driver_sql
                change("UPDATE users SET email = 'different@example.invalid'")
                self.assertFalse(allowed())
                change('UPDATE users SET email = ?', (original,))
                change('UPDATE users SET is_superuser = 1')
                self.assertFalse(allowed())
                change('UPDATE users SET is_superuser = 0')
                change('UPDATE users SET is_active = 0')
                self.assertFalse(allowed())
                change('UPDATE users SET is_active = 1')
                change('UPDATE auth_sessions SET user_uuid = ?', (uuid4().hex,))
                self.assertFalse(allowed())
                change('UPDATE auth_sessions SET user_uuid = ?', (owner,))
                change("UPDATE auth_sessions SET expires_at = '2029-12-31 00:00:00'")
                self.assertFalse(allowed())
                change("UPDATE auth_sessions SET expires_at = '2030-01-02 00:00:00'")
                self.assertTrue(allowed())
                change('DELETE FROM auth_sessions')
                self.assertFalse(allowed())
        finally:
            engine.dispose()

    def test_challenge_delivery_requires_current_account_and_lease(self):
        import app.models
        from app.integrations.challenge_authorization import challenge_delivery_authorized
        from app.modules.auth.models import EmailVerificationChallenge, PasswordResetChallenge

        engine = create_engine("sqlite:///:memory:", execution_options={
            "schema_translate_map": {"users": None, "auth": None},
        })
        owner = uuid4().hex
        now = datetime(2030, 1, 1, tzinfo=UTC)
        recipient = "synthetic@example.invalid"
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32), email TEXT, is_active BOOLEAN, email_verified_at DATETIME)")
                connection.exec_driver_sql("INSERT INTO users VALUES (1, ?, ?, 1, NULL)", (owner, recipient))
                for model in (EmailVerificationChallenge, PasswordResetChallenge):
                    table = model.__tablename__
                    connection.exec_driver_sql(f"CREATE TABLE {table} (user_id INTEGER PRIMARY KEY, user_uuid CHAR(32), email TEXT, token_digest TEXT, expires_at DATETIME, delivery_attempts INTEGER)")
                    connection.exec_driver_sql(f"INSERT INTO {table} VALUES (1, ?, ?, 'synthetic-digest', '2030-01-02 00:00:00', 2)", (owner, recipient))
            with Session(engine) as session:
                verification = EmailVerificationChallenge.__table__
                reset = PasswordResetChallenge.__table__
                def allowed(jobs=verification, **changes):
                    options = dict(digest="synthetic-digest", recipient=recipient, now=now, attempts=2, require_unverified=True)
                    options.update(changes)
                    return challenge_delivery_authorized(session, jobs, **options)
                self.assertTrue(allowed())
                self.assertFalse(allowed(attempts=1))
                self.assertFalse(allowed(recipient="changed@example.invalid"))
                self.assertFalse(allowed(digest="unknown-digest"))
                self.assertFalse(allowed(now=datetime(2030, 1, 3, tzinfo=UTC)))
                session.connection().exec_driver_sql("UPDATE email_verification_challenges SET user_uuid = ?", (uuid4().hex,))
                self.assertFalse(allowed())
                session.connection().exec_driver_sql("UPDATE email_verification_challenges SET user_uuid = ?", (owner,))
                session.connection().exec_driver_sql("UPDATE users SET email_verified_at = '2029-12-31 00:00:00'")
                self.assertFalse(allowed())
                self.assertTrue(allowed(reset, require_unverified=False))
                session.connection().exec_driver_sql("UPDATE users SET is_active = 0")
                self.assertFalse(allowed(reset, require_unverified=False))
                session.rollback()
        finally:
            engine.dispose()
