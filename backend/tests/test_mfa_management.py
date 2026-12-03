"""Verify administrator enrollment persistence without real credentials."""

import unittest
from uuid import uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import Session


class MfaManagementTests(unittest.TestCase):
    def test_enrollment_preserves_identity_and_transaction_guarantees(self):
        import app.models
        from app.modules.auth.public import EnrollmentSnapshot, save_enrollment
        from app.modules.users.public import AdministratorIdentity

        engine = create_engine("sqlite:///:memory:", execution_options={
            "schema_translate_map": {"users": None, "auth": None},
        })
        owner = uuid4()
        identity = AdministratorIdentity(1, owner, "synthetic@example.invalid")
        initial = EnrollmentSnapshot(identity, None)
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32), email TEXT, is_active BOOLEAN, is_superuser BOOLEAN)")
                connection.exec_driver_sql("CREATE TABLE admin_mfa (user_id INTEGER PRIMARY KEY, user_uuid CHAR(32) NOT NULL, encrypted_secret TEXT NOT NULL, last_used_step INTEGER NOT NULL)")
                connection.exec_driver_sql("CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL)")
                connection.exec_driver_sql("INSERT INTO users VALUES (1, ?, ?, 1, 1)", (owner.hex, identity.email))
                connection.exec_driver_sql("INSERT INTO auth_sessions VALUES ('own', 1), ('other', 2)")
            with Session(engine) as session, session.begin():
                self.assertTrue(save_enrollment(session, initial, "synthetic-enrollment", 100))
            with engine.connect() as connection:
                self.assertEqual(connection.exec_driver_sql("SELECT user_uuid, encrypted_secret, last_used_step FROM admin_mfa").one(), (owner.hex, "synthetic-enrollment", 100))
                self.assertEqual(connection.exec_driver_sql("SELECT id FROM auth_sessions").scalars().all(), ["other"])
            with Session(engine) as session, session.begin():
                self.assertFalse(save_enrollment(session, initial, "stale", 101))
            current = EnrollmentSnapshot(identity, "synthetic-enrollment")
            with Session(engine) as session:
                self.assertTrue(save_enrollment(session, current, "rolled-back", 101))
                session.rollback()
            with engine.connect() as connection:
                self.assertEqual(connection.exec_driver_sql("SELECT encrypted_secret FROM admin_mfa").scalar_one(), "synthetic-enrollment")
            with Session(engine) as session, session.begin():
                self.assertTrue(save_enrollment(session, current, "rotated", 102))
            with engine.begin() as connection:
                connection.exec_driver_sql("UPDATE admin_mfa SET user_uuid = ?", (uuid4().hex,))
            with Session(engine) as session, session.begin():
                self.assertFalse(save_enrollment(session, EnrollmentSnapshot(identity, "rotated"), "wrong-owner", 103))
            with engine.begin() as connection:
                connection.exec_driver_sql("UPDATE admin_mfa SET user_uuid = ?", (owner.hex,))
                connection.exec_driver_sql("UPDATE users SET is_active = 0")
            with Session(engine) as session, session.begin():
                self.assertFalse(save_enrollment(session, EnrollmentSnapshot(identity, "rotated"), "inactive", 104))
            with engine.connect() as connection:
                self.assertEqual(connection.exec_driver_sql("SELECT encrypted_secret FROM admin_mfa").scalar_one(), "rotated")
        finally:
            engine.dispose()
