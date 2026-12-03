"""Regression tests for explicit operator account provisioning."""

import unittest
from unittest.mock import patch

from app import models, provision_account
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


class ProvisionAccountTests(unittest.TestCase):
    password = "synthetic-provision-test-password-412"

    def setUp(self):
        from app.shared.db.base import SQLITE_SCHEMA_MAP
        from sqlalchemy import BLANK_SCHEMA, MetaData

        engine = create_engine("sqlite:///:memory:", hide_parameters=True, execution_options={"schema_translate_map": SQLITE_SCHEMA_MAP})
        self.addCleanup(engine.dispose)
        metadata = MetaData()
        for table in models.User.metadata.tables.values():
            table.to_metadata(metadata, schema=None, referred_schema_fn=lambda *args: BLANK_SCHEMA)
        metadata.create_all(engine)
        self.sessions = sessionmaker(bind=engine)
        session_override = patch.object(
            provision_account, "SessionLocal", self.sessions
        )
        session_override.start()
        self.addCleanup(session_override.stop)

    def test_explicit_roles_and_duplicate_does_not_change_account(self):
        with self.sessions() as session:
            self.assertIsNone(session.scalar(select(models.User.id)))

        provision_account.provision_account("adult@example.com", self.password)
        with self.sessions() as session:
            original_hash = session.scalar(select(models.User.hashed_password))

        with self.assertRaisesRegex(ValueError, "already exists"):
            provision_account.provision_account(
                "adult@example.com", "synthetic-different-password-918", admin=True
            )
        provision_account.provision_account(
            "admin@example.com", self.password, admin=True
        )

        with self.sessions() as session:
            accounts = {
                user.email: user
                for user in session.scalars(select(models.User)).unique()
            }
            self.assertEqual(set(accounts), {"adult@example.com", "admin@example.com"})
            adult, admin = accounts["adult@example.com"], accounts["admin@example.com"]
            self.assertFalse(adult.is_superuser)
            self.assertTrue(admin.is_superuser)
            self.assertEqual(adult.hashed_password, original_hash)
            self.assertNotEqual(adult.hashed_password, admin.hashed_password)
            for user in (adult, admin):
                self.assertTrue(user.is_active)
                self.assertFalse(user.is_youth)
                self.assertIsNone(user.terms_version)
                self.assertIsNone(user.terms_accepted_at)
                self.assertIsNotNone(user.profile)
                self.assertNotIn(self.password, user.hashed_password)

    def test_invalid_input_leaves_database_empty(self):
        for email, password in [
            ("adult@example.com", "too short"),
            ("not-an-email", self.password),
        ]:
            with self.subTest(email=email), self.assertRaises(ValueError):
                provision_account.provision_account(email, password, admin=True)
        with self.sessions() as session:
            self.assertIsNone(session.scalar(select(models.User.id)))

    def test_noninteractive_cli_refuses_before_provisioning(self):
        with (
            patch("sys.argv", ["provision_account", "--admin"]),
            patch.object(provision_account.sys.stdin, "isatty", return_value=False),
            patch.object(provision_account, "provision_account") as create,
        ):
            with self.assertRaisesRegex(SystemExit, "requires an interactive terminal"):
                provision_account.main()
            create.assert_not_called()
