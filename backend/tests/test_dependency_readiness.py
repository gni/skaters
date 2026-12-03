"""Regression coverage for dependency-aware application readiness."""

import unittest
from unittest.mock import patch

from redis.exceptions import RedisError
from sqlalchemy.exc import SQLAlchemyError


class SharedAuthReadinessTests(unittest.TestCase):
    def test_disabled_shared_limits_do_not_contact_redis(self):
        from app.shared.security import rate_limit

        with patch.object(rate_limit, 'shared_auth_limits_enabled', return_value=False), patch.object(rate_limit, '_redis_client') as client:
            self.assertTrue(rate_limit.shared_auth_limits_ready())
            client.assert_not_called()

    def test_enabled_shared_limits_require_redis(self):
        from app.shared.security import rate_limit

        with patch.object(rate_limit, 'shared_auth_limits_enabled', return_value=True), patch.object(rate_limit, '_redis_client') as client:
            client.return_value.ping.return_value = True
            self.assertTrue(rate_limit.shared_auth_limits_ready())
            client.return_value.ping.assert_called_once_with()

    def test_redis_failure_reports_not_ready(self):
        from app.shared.security import rate_limit

        with patch.object(rate_limit, 'shared_auth_limits_enabled', return_value=True), patch.object(rate_limit, '_redis_client') as client:
            client.return_value.ping.side_effect = RedisError('Synthetic dependency failure')
            self.assertFalse(rate_limit.shared_auth_limits_ready())

    def test_invalid_configuration_reports_not_ready(self):
        from app.shared.security import rate_limit

        with patch.object(rate_limit, 'shared_auth_limits_enabled', side_effect=ValueError('Synthetic configuration failure')), patch.object(rate_limit, '_redis_client') as client:
            self.assertFalse(rate_limit.shared_auth_limits_ready())
            client.assert_not_called()


class ApplicationReadinessTests(unittest.TestCase):
    def test_ready_when_dependencies_are_available(self):
        from app import main

        with patch.object(main, 'engine') as engine, patch.object(main, 'database_schema_ready', return_value=True), patch.object(main, 'shared_auth_limits_ready', return_value=True) as redis_ready:
            connection_context = engine.connect.return_value

            def check_redis():
                connection_context.__exit__.assert_called_once()
                return True

            redis_ready.side_effect = check_redis
            self.assertEqual(main.readiness(), {'status': 'ready'})
            redis_ready.assert_called_once_with()

    def test_redis_unavailable_reports_503(self):
        from app import main

        with patch.object(main, 'engine'), patch.object(main, 'database_schema_ready', return_value=True), patch.object(main, 'shared_auth_limits_ready', return_value=False):
            self.assertEqual(main.readiness().status_code, 503)

    def test_schema_not_ready_skips_redis(self):
        from app import main

        with patch.object(main, 'engine'), patch.object(main, 'database_schema_ready', return_value=False), patch.object(main, 'shared_auth_limits_ready') as redis_ready:
            self.assertEqual(main.readiness().status_code, 503)
            redis_ready.assert_not_called()

    def test_database_failure_skips_redis(self):
        from app import main

        with patch.object(main, 'engine') as engine, patch.object(main, 'shared_auth_limits_ready') as redis_ready:
            engine.connect.side_effect = SQLAlchemyError('Synthetic database failure')
            self.assertEqual(main.readiness().status_code, 503)
            redis_ready.assert_not_called()
