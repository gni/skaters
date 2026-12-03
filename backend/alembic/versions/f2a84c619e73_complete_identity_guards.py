"""Complete transitional identity and UUID ownership validation."""

from alembic import op

revision = 'f2a84c619e73'
down_revision = 'd7b93e1a6240'
branch_labels = None
depends_on = None

IDENTITIES = (('users', 'users'), ('skateparks', 'check_ins'))
REFERENCES = (
    ('rides', 'free_rides', 'user_id', 'user_uuid', False),
    ('skateparks', 'skateparks', 'created_by_user_id', 'created_by_user_uuid', True),
    ('skateparks', 'check_ins', 'user_id', 'user_uuid', False),
    ('skateparks', 'favorite_parks', 'user_id', 'user_uuid', False),
    ('skateparks', 'logbook_visits', 'user_id', 'user_uuid', False),
)


def _invalid(row, legacy, stable, nullable, postgres):
    target = 'users.users' if postgres else 'users'
    null_invalid = f'{row}.{stable} IS NOT NULL' if nullable else 'TRUE'
    return f'''(
        ({row}.{legacy} IS NULL AND {null_invalid})
        OR ({row}.{legacy} IS NOT NULL AND (
            {row}.{stable} IS NULL OR NOT EXISTS (
                SELECT 1 FROM {target} AS account
                WHERE account.id = {row}.{legacy}
                  AND account.stable_id = {row}.{stable}
            )
        ))
    )'''


def upgrade() -> None:
    postgres = op.get_context().dialect.name == 'postgresql'
    if postgres:
        tables = {f'{schema}.{table}' for schema, table in IDENTITIES}
        tables.update(f'{schema}.{table}' for schema, table, *_ in REFERENCES)
        op.execute(f"LOCK TABLE {', '.join(sorted(tables))} IN SHARE ROW EXCLUSIVE MODE")
    else:
        op.execute('CREATE TEMP TABLE identity_guard_preflight (violations INTEGER CHECK (violations = 0))')

    for schema, table, legacy, stable, nullable in REFERENCES:
        qualified = f'{schema}.{table}' if postgres else table
        invalid = _invalid('source', legacy, stable, nullable, postgres)
        query = f'SELECT 1 FROM {qualified} AS source WHERE {invalid}'
        if postgres:
            op.execute(f"DO $$ BEGIN IF EXISTS ({query}) THEN RAISE EXCEPTION 'Inconsistent account UUID in {table}'; END IF; END; $$")
        else:
            op.execute(f'INSERT INTO identity_guard_preflight SELECT CASE WHEN EXISTS ({query}) THEN 1 ELSE 0 END')
    if not postgres:
        op.execute('DROP TABLE temp.identity_guard_preflight')

    if postgres:
        op.execute('''
            CREATE FUNCTION users.prevent_legacy_identity_change()
            RETURNS trigger LANGUAGE plpgsql
            SET search_path = pg_catalog, pg_temp AS $$
            BEGIN
                IF NEW.id IS DISTINCT FROM OLD.id THEN
                    RAISE EXCEPTION 'Legacy identity cannot change' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END;
            $$
        ''')
    for schema, table in IDENTITIES:
        trigger = f'trg_{table}_legacy_id_immutable'
        if postgres:
            op.execute(f'CREATE TRIGGER {trigger} BEFORE UPDATE ON {schema}.{table} FOR EACH ROW EXECUTE FUNCTION users.prevent_legacy_identity_change()')
        else:
            op.execute(f'''
                CREATE TRIGGER {trigger} BEFORE UPDATE ON {table}
                WHEN NEW.id IS NOT OLD.id
                BEGIN SELECT RAISE(ABORT, 'Legacy identity cannot change'); END
            ''')

    for schema, table, legacy, stable, nullable in REFERENCES:
        trigger = f'trg_{table}_account_uuids_validate'
        invalid = _invalid('NEW', legacy, stable, nullable, postgres)
        if postgres:
            function = f'{schema}.validate_{table}_account_uuids'
            op.execute(f'''
                CREATE FUNCTION {function}() RETURNS trigger LANGUAGE plpgsql
                SET search_path = pg_catalog, pg_temp AS $$
                BEGIN
                    IF {invalid} THEN
                        RAISE EXCEPTION 'Invalid account UUID in {table}' USING ERRCODE = '23514';
                    END IF;
                    RETURN NEW;
                END;
                $$
            ''')
            op.execute(f'CREATE TRIGGER {trigger} BEFORE INSERT OR UPDATE OF {legacy}, {stable} ON {schema}.{table} FOR EACH ROW EXECUTE FUNCTION {function}()')
        else:
            for event, suffix in (('INSERT', 'insert'), (f'UPDATE OF {legacy}, {stable}', 'update')):
                op.execute(f'''
                    CREATE TRIGGER {trigger}_{suffix} BEFORE {event} ON {table}
                    WHEN {invalid}
                    BEGIN SELECT RAISE(ABORT, 'Invalid account UUID in {table}'); END
                ''')


def downgrade() -> None:
    postgres = op.get_context().dialect.name == 'postgresql'
    for schema, table, *_ in reversed(REFERENCES):
        trigger = f'trg_{table}_account_uuids_validate'
        if postgres:
            op.execute(f'DROP TRIGGER {trigger} ON {schema}.{table}')
            op.execute(f'DROP FUNCTION {schema}.validate_{table}_account_uuids()')
        else:
            op.execute(f'DROP TRIGGER {trigger}_insert')
            op.execute(f'DROP TRIGGER {trigger}_update')
    for schema, table in reversed(IDENTITIES):
        trigger = f'trg_{table}_legacy_id_immutable'
        op.execute(f'DROP TRIGGER {trigger}' + (f' ON {schema}.{table}' if postgres else ''))
    if postgres:
        op.execute('DROP FUNCTION users.prevent_legacy_identity_change()')
