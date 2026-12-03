"""Check the release schema without modifying the database."""

from functools import lru_cache
from pathlib import Path

from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.engine import Connection


@lru_cache(maxsize=1)
def _release_heads() -> frozenset[str]:
    migrations = Path(__file__).resolve().parents[1] / "alembic"
    return frozenset(ScriptDirectory(str(migrations)).get_heads())


def database_schema_ready(connection: Connection) -> bool:
    expected = _release_heads()
    actual = frozenset(MigrationContext.configure(connection).get_current_heads())
    if not expected or actual != expected:
        return False
    postgres = connection.dialect.name == "postgresql"
    auth = "auth." if postgres else ""
    parks = "skateparks." if postgres else ""
    location = "location." if postgres else ""
    users = "users." if postgres else ""
    guardians = "guardians." if postgres else ""
    rides = "rides." if postgres else ""
    account_references = (
        ("auth", "auth_sessions", "user_uuid"),
        ("auth", "admin_mfa", "user_uuid"),
        ("auth", "email_verification_challenges", "user_uuid"),
        ("auth", "email_change_challenges", "user_uuid, session_id, original_email, email, token_digest, expires_at, delivery_payload, delivery_due_at, delivery_attempts"),
        ("auth", "password_reset_challenges", "user_uuid"),
        ("friends", "friendships", "requester_uuid, addressee_uuid"),
        ("friends", "user_blocks", "blocker_uuid, blocked_uuid"),
        ("friends", "account_abuse_reports", "reporter_id, reporter_uuid, target_id, target_uuid, category, note, reported_username, created_at"),
        ("guardians", "guardian_links", "skater_uuid, guardian_uuid"),
        ("location", "location_shares", "sharer_uuid, viewer_uuid"),
        ("location", "share_revisions", "owner_uuid, recipient_uuid"),
        ("meetups", "meetup_spots", "owner_uuid, friend_uuid"),
    )
    for schema, table, columns in account_references:
        prefix = f"{schema}." if postgres else ""
        connection.execute(text(f"SELECT {columns} FROM {prefix}{table} WHERE 1 = 0")).close()
    connection.execute(
        text(f"SELECT user_uuid FROM {rides}free_rides WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT user_uuid, client_ride_id FROM {rides}deleted_ride_keys WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT stable_id, terms_version, terms_accepted_at FROM {users}users WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT last_check_in_uuid, check_in_cooldown_until FROM {users}profiles WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT shared_check_in_uuid FROM {guardians}guardian_links WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT stable_id FROM {parks}check_ins WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT refresh_token_hash, admin_mfa_verified FROM {auth}auth_sessions WHERE 1 = 0")
    ).close()
    connection.execute(
        text(
            f"SELECT user_id, encrypted_secret, last_used_step FROM {auth}admin_mfa WHERE 1 = 0"
        )
    ).close()
    connection.execute(
        text(f"SELECT user_id, user_uuid, park_id FROM {parks}favorite_parks WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT created_by_user_uuid, listing_state, manual_metadata FROM {parks}skateparks WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT user_id, user_uuid, park_id, category, note, suggested_name, suggested_latitude, suggested_longitude, park_snapshot, created_at, expires_at FROM {parks}park_correction_reports WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT user_uuid FROM {parks}check_ins WHERE 1 = 0")
    ).close()
    connection.execute(
        text(f"SELECT user_uuid FROM {parks}logbook_visits WHERE 1 = 0")
    ).close()
    connection.execute(
        text(
            f"SELECT session_id, token_hash, spent_at FROM {auth}spent_refresh_tokens WHERE 1 = 0"
        )
    ).close()
    connection.execute(
        text(
            f"SELECT delivery_payload, delivery_due_at, delivery_attempts FROM {auth}password_reset_challenges WHERE 1 = 0"
        )
    ).close()
    connection.execute(
        text(
            f"SELECT owner_id, recipient_id, kind, revision FROM {location}share_revisions WHERE 1 = 0"
        )
    ).close()
    if postgres:
        connection.execute(text("SELECT skateparks.normalize_park_search('École')")).close()
    return True


def main() -> None:
    from sqlalchemy.exc import SQLAlchemyError

    from app.shared.db.session import engine

    try:
        with engine.connect() as connection:
            if database_schema_ready(connection):
                return
    except SQLAlchemyError:
        pass
    raise SystemExit(
        "Database schema check failed; verify the target database and Alembic migrations before starting the API."
    )


if __name__ == "__main__":
    main()
