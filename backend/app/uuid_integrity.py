"""Explicit, read-only audit of transitional UUID reference integrity."""

from sqlalchemy import text
from sqlalchemy.engine import Connection

# Source schema/table, target schema/table, legacy ID, stable UUID, nullable.
REFERENCES = (
    ('auth', 'auth_sessions', 'users', 'users', 'user_id', 'user_uuid', False),
    ('auth', 'admin_mfa', 'users', 'users', 'user_id', 'user_uuid', False),
    ('auth', 'email_verification_challenges', 'users', 'users', 'user_id', 'user_uuid', False),
    ('auth', 'email_change_challenges', 'users', 'users', 'user_id', 'user_uuid', False),
    ('auth', 'password_reset_challenges', 'users', 'users', 'user_id', 'user_uuid', False),
    ('friends', 'friendships', 'users', 'users', 'requester_id', 'requester_uuid', False),
    ('friends', 'friendships', 'users', 'users', 'addressee_id', 'addressee_uuid', False),
    ('friends', 'user_blocks', 'users', 'users', 'blocker_id', 'blocker_uuid', False),
    ('friends', 'user_blocks', 'users', 'users', 'blocked_id', 'blocked_uuid', False),
    ('friends', 'account_abuse_reports', 'users', 'users', 'reporter_id', 'reporter_uuid', False),
    ('friends', 'account_abuse_reports', 'users', 'users', 'target_id', 'target_uuid', False),
    ('guardians', 'guardian_links', 'users', 'users', 'skater_id', 'skater_uuid', False),
    ('guardians', 'guardian_links', 'users', 'users', 'guardian_id', 'guardian_uuid', True),
    ('location', 'location_shares', 'users', 'users', 'sharer_id', 'sharer_uuid', False),
    ('location', 'location_shares', 'users', 'users', 'viewer_id', 'viewer_uuid', False),
    ('location', 'share_revisions', 'users', 'users', 'owner_id', 'owner_uuid', False),
    ('location', 'share_revisions', 'users', 'users', 'recipient_id', 'recipient_uuid', False),
    ('meetups', 'meetup_spots', 'users', 'users', 'owner_id', 'owner_uuid', False),
    ('meetups', 'meetup_spots', 'users', 'users', 'friend_id', 'friend_uuid', False),
    ('rides', 'free_rides', 'users', 'users', 'user_id', 'user_uuid', False),
    ('skateparks', 'skateparks', 'users', 'users', 'created_by_user_id', 'created_by_user_uuid', True),
    ('skateparks', 'check_ins', 'users', 'users', 'user_id', 'user_uuid', False),
    ('skateparks', 'favorite_parks', 'users', 'users', 'user_id', 'user_uuid', False),
    ('skateparks', 'park_correction_reports', 'users', 'users', 'user_id', 'user_uuid', False),
    ('skateparks', 'logbook_visits', 'users', 'users', 'user_id', 'user_uuid', False),
    ('users', 'profiles', 'skateparks', 'check_ins', 'last_check_in_id', 'last_check_in_uuid', True),
    ('guardians', 'guardian_links', 'skateparks', 'check_ins', 'shared_check_in_id', 'shared_check_in_uuid', True),
)


def inconsistent_references(connection: Connection) -> dict[str, int]:
    postgres = connection.dialect.name == 'postgresql'
    if not postgres and connection.dialect.name != 'sqlite':
        raise ValueError('Unsupported database dialect')
    failures = {}
    for schema, table, target_schema, target_table, legacy, stable, nullable in REFERENCES:
        source = f'{schema}.{table}' if postgres else table
        target = f'{target_schema}.{target_table}' if postgres else target_table
        invalid_null = (
            f'(s.{legacy} IS NULL AND s.{stable} IS NOT NULL)'
            if nullable else f's.{legacy} IS NULL'
        )
        count = connection.scalar(text(f'''
            SELECT count(*) FROM {source} AS s
            LEFT JOIN {target} AS t ON t.id = s.{legacy}
            WHERE {invalid_null}
               OR (s.{legacy} IS NOT NULL AND
                   (t.id IS NULL OR s.{stable} IS NULL OR t.stable_id IS NULL OR s.{stable} <> t.stable_id))
        '''))
        if count:
            failures[f'{schema}.{table}.{stable}'] = int(count)
    return failures


def main() -> None:
    import argparse
    from sqlalchemy.exc import SQLAlchemyError

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--confirm-read-only-audit', action='store_true', required=True)
    parser.parse_args()

    from app.shared.db.session import engine
    from app.schema_readiness import database_schema_ready

    try:
        with engine.connect() as connection, connection.begin():
            if connection.dialect.name == 'postgresql':
                connection.execute(text('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY'))
                connection.execute(text("SET LOCAL statement_timeout = '30s'"))
                connection.execute(text("SET LOCAL lock_timeout = '2s'"))
            if not database_schema_ready(connection):
                raise SystemExit('Schema does not match the release head.')
            failures = inconsistent_references(connection)
    except SQLAlchemyError:
        raise SystemExit('UUID integrity audit could not complete.') from None
    if failures:
        for name, count in sorted(failures.items()):
            print(f'{name}: {count} inconsistent references')
        raise SystemExit('UUID integrity audit failed.')
    print(f'UUID integrity audit passed: {len(REFERENCES)} reference columns.')


if __name__ == '__main__':
    main()
