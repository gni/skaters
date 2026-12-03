"""Run backend security regressions without loading local deployment settings."""

import json
import os
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from base64 import urlsafe_b64encode
from pathlib import Path


def require_explicit_uuid_writes(database: Path) -> None:
    """Assert that the disposable database has validation-only UUID guards."""
    groups = (
        ("auth_sessions", "account_uuids"),
        ("admin_mfa", "account_uuids"),
        ("email_verification_challenges", "account_uuids"),
        ("email_change_challenges", "account_uuids"),
        ("park_correction_reports", "account_uuids"),
        ("password_reset_challenges", "account_uuids"),
        ("friendships", "account_uuids"),
        ("user_blocks", "account_uuids"),
        ("account_abuse_reports", "account_uuids"),
        ("guardian_links", "account_uuids"),
        ("location_shares", "account_uuids"),
        ("share_revisions", "account_uuids"),
        ("meetup_spots", "account_uuids"),
        ("free_rides", "account_uuids"),
        ("skateparks", "account_uuids"),
        ("check_ins", "account_uuids"),
        ("favorite_parks", "account_uuids"),
        ("logbook_visits", "account_uuids"),
        ("profiles", "last_check_in_uuid"),
        ("guardian_links", "shared_check_in_uuid"),
    )
    connection = sqlite3.connect(database)
    try:
        triggers = dict(connection.execute("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'"))
        for table, suffix in groups:
            for operation in ("insert", "update"):
                previous = f"trg_{table}_{suffix}_{operation}"
                current = f"trg_{table}_{suffix}_validate_{operation}"
                if previous in triggers or current not in triggers:
                    raise RuntimeError(f"Explicit UUID migration incomplete: {table}.{suffix}")
                if "RAISE(ABORT" not in triggers[current] or "UPDATE " + table + " SET" in triggers[current]:
                    raise RuntimeError(f"Unexpected UUID validation trigger: {current}")
        for table in ("users", "check_ins"):
            name = f"trg_{table}_legacy_id_immutable"
            if name not in triggers or "NEW.id IS NOT OLD.id" not in triggers[name]:
                raise RuntimeError(f"Legacy identity protection missing: {table}")
        print("Explicit UUID validation enabled: all reference and legacy identity guards confirmed", flush=True)
    finally:
        connection.close()


def main() -> None:
    backend = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="skaters-security-tests-") as directory:
        scratch = Path(directory)
        ignore = shutil.ignore_patterns(".env*", "__pycache__", "*.pyc")
        for name in ("app", "alembic", "tests"):
            shutil.copytree(backend / name, scratch / name, ignore=ignore)
        shutil.copyfile(backend / "alembic.ini", scratch / "alembic.ini")
        env = {
            "PATH": os.defpath,
            "PYTHONDONTWRITEBYTECODE": "1",
            "DATABASE_URL": f"sqlite:///{scratch / 'security-tests.db'}",
            "SECRET_KEY": secrets.token_hex(32),
            "SKATERS_ADMIN_MFA_KEY": urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii"),
            "COOKIE_SECURE": "false",
            "SKATERS_SHARED_AUTH_LIMITS": "0",
            "CORS_ORIGINS": json.dumps(["https://security-tests.invalid"]),
            "SKATERS_ALLOW_NONDURABLE_EMAIL": "1",
        }
        explicit_uuids = "--explicit-uuids" in sys.argv[1:]
        test_filters = [
            argument
            for pattern in sys.argv[1:]
            if pattern != "--explicit-uuids"
            for argument in ("-k", pattern)
        ]
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=scratch, env=env, check=True)
        if explicit_uuids:
            require_explicit_uuid_writes(scratch / "security-tests.db")
        subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py", "-v", *test_filters], cwd=scratch, env=env, check=True)


if __name__ == "__main__":
    main()
