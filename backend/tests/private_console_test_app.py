"""Disposable private-console API fixture without a Redis server.

Uses the existing in-process attempt budgets for authentication tests only.
Shared Redis rate limits and production readiness require separate deployment verification.
"""

import os
from pathlib import Path
from unittest.mock import patch

scratch = Path.cwd()
if (
    not scratch.name.startswith("skaters-security-tests-")
    or os.environ.get("DATABASE_URL") != f"sqlite:///{scratch / 'security-tests.db'}"
    or os.environ.get("SKATERS_SERVICE_SURFACE") != "private"
    or os.environ.get("COOKIE_SECURE") != "true"
    or os.environ.get("COOKIE_SAMESITE") != "strict"
    or os.environ.get("SKATERS_SHARED_AUTH_LIMITS") != "1"
):
    raise RuntimeError("Private console test app requires the isolated security test runner")

from app.config import settings, shared_auth_limits_enabled
from app.shared.security import rate_limit

if not shared_auth_limits_enabled(cookie_secure=settings.cookie_secure):
    raise RuntimeError("Private console configuration must require shared security limits")

# This process-local substitution is restricted to the disposable test fixture.
# Retain the real local attempt budgets, cookie policies, MFA, session checks,
# authorization predicates and independent signing keys.
patch.object(rate_limit, "shared_auth_limits_enabled", return_value=False).start()

# The isolated console fixture also has no Redis Pub/Sub service. Keep the
# production transport requirement intact; distributed delivery has separate
# deterministic fixtures and requires deployment acceptance.
from app.integrations import location_fanout

patch.object(location_fanout, "shared_auth_limits_enabled", return_value=False).start()

from app.main import app
