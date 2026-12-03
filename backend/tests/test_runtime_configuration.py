"""Focused regression for centralized infrastructure configuration."""

import os
import unittest
from unittest.mock import patch


class RuntimeConfigurationTests(unittest.TestCase):
    def test_runtime_configuration_preserves_flags_and_bounds(self):
        from app.config import (
            email_delivery_mode,
            email_queue_enabled,
            external_maintenance_enabled,
            positive_environment_int,
            redis_password,
            shared_auth_limits_enabled,
        )

        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(email_delivery_mode())
            self.assertFalse(email_queue_enabled())
            self.assertFalse(external_maintenance_enabled())
            self.assertFalse(shared_auth_limits_enabled(cookie_secure=False))
            self.assertTrue(shared_auth_limits_enabled(cookie_secure=True))
            self.assertEqual(positive_environment_int("SKATERS_DB_POOL_SIZE", "2"), 2)
            with self.assertRaises(ValueError):
                redis_password()

            os.environ["SKATERS_ALLOW_NONDURABLE_EMAIL"] = "1"
            self.assertIs(email_delivery_mode(), False)
            os.environ["SKATERS_EMAIL_QUEUE_ENABLED"] = "1"
            self.assertIs(email_delivery_mode(), True)
            self.assertTrue(email_queue_enabled())
            os.environ["SKATERS_MAINTENANCE_EXTERNAL"] = "1"
            self.assertTrue(external_maintenance_enabled())

            os.environ["SKATERS_SHARED_AUTH_LIMITS"] = "0"
            with self.assertRaises(ValueError):
                shared_auth_limits_enabled(cookie_secure=True)
            os.environ["SKATERS_SHARED_AUTH_LIMITS"] = "invalid"
            with self.assertRaises(ValueError):
                shared_auth_limits_enabled(cookie_secure=False)

            for invalid in ("0", "-1", "abc"):
                os.environ["SKATERS_DB_POOL_SIZE"] = invalid
                with self.assertRaises(ValueError):
                    positive_environment_int("SKATERS_DB_POOL_SIZE", "2")
            os.environ["SKATERS_DB_POOL_SIZE"] = "3"
            self.assertEqual(positive_environment_int("SKATERS_DB_POOL_SIZE", "2"), 3)

            os.environ["SKATERS_REDIS_PASSWORD"] = "invalid"
            with self.assertRaises(ValueError):
                redis_password()
            os.environ["SKATERS_REDIS_PASSWORD"] = "a" * 64
            self.assertEqual(redis_password(), "a" * 64)

    def test_development_bootstrap_configuration(self):
        from app.config import development_account_credentials, development_bootstrap_enabled

        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(development_bootstrap_enabled())
            self.assertEqual(development_account_credentials(), ("", ""))
            os.environ["SKATERS_DEV_BOOTSTRAP"] = "1"
            os.environ["DEV_ACCOUNT_EMAIL"] = "synthetic@example.invalid"
            os.environ["DEV_ACCOUNT_PASSWORD"] = "synthetic-development-password"
            self.assertTrue(development_bootstrap_enabled())
            self.assertEqual(development_account_credentials(), (
                "synthetic@example.invalid", "synthetic-development-password",
            ))

    def test_self_hosted_routing_rejects_external_endpoint(self):
        from pydantic import ValidationError
        from app.config import Settings

        configuration = {
            "_env_file": None,
            "database_url": "sqlite:///:memory:",
            "secret_key": "synthetic-test-signing-key",
            "cookie_secure": False,
            "require_local_routing": True,
        }
        local = Settings(**configuration, valhalla_route_url="http://maps-routing:8002/route")
        self.assertTrue(local.require_local_routing)
        for invalid in (
            "https://valhalla1.openstreetmap.de/route",
            "http://maps-routing.example.invalid:8002/route",
            "http://maps-routing:8002/other",
            "http://maps-routing:8002/route?unexpected=1",
        ):
            with self.subTest(endpoint=invalid), self.assertRaises(ValidationError):
                Settings(**configuration, valhalla_route_url=invalid)

    def test_encryption_configuration(self):
        from app.config import admin_mfa_key, email_queue_key, other_application_secrets

        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(admin_mfa_key(), "")
            with self.assertRaises(ValueError):
                email_queue_key()
            os.environ["SKATERS_EMAIL_QUEUE_KEY"] = "a" * 64
            os.environ["SKATERS_REDIS_PASSWORD"] = "a" * 64
            with self.assertRaises(ValueError):
                email_queue_key()
            os.environ["SKATERS_REDIS_PASSWORD"] = "b" * 64
            self.assertEqual(email_queue_key(), "a" * 64)
            os.environ["SKATERS_ADMIN_MFA_KEY"] = "synthetic-current"
            os.environ["SKATERS_PREVIOUS_ADMIN_MFA_KEY"] = "synthetic-previous"
            self.assertEqual(admin_mfa_key(), "synthetic-current")
            self.assertEqual(admin_mfa_key("SKATERS_PREVIOUS_ADMIN_MFA_KEY"), "synthetic-previous")
            self.assertIn("a" * 64, other_application_secrets())
            with self.assertRaises(ValueError):
                admin_mfa_key("UNKNOWN_KEY")
