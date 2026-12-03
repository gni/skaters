"""Add transitional UUID account references to the remaining domains."""

import sqlalchemy as sa
from alembic import op

revision = "c8e42b719d60"
down_revision = "b4a83e71c602"
branch_labels = None
depends_on = None

# Schema, table, existing primary key, (legacy column, UUID column, nullable).
TABLES = (
    ("auth", "auth_sessions", ("id",), (("user_id", "user_uuid", False),)),
    ("auth", "admin_mfa", ("user_id",), (("user_id", "user_uuid", False),)),
    ("auth", "email_verification_challenges", ("user_id",), (("user_id", "user_uuid", False),)),
    ("auth", "password_reset_challenges", ("user_id",), (("user_id", "user_uuid", False),)),
    ("friends", "friendships", ("id",), (("requester_id", "requester_uuid", False), ("addressee_id", "addressee_uuid", False))),
    ("friends", "user_blocks", ("blocker_id", "blocked_id"), (("blocker_id", "blocker_uuid", False), ("blocked_id", "blocked_uuid", False))),
    ("guardians", "guardian_links", ("skater_id",), (("skater_id", "skater_uuid", False), ("guardian_id", "guardian_uuid", True))),
    ("location", "location_shares", ("id",), (("sharer_id", "sharer_uuid", False), ("viewer_id", "viewer_uuid", False))),
    ("location", "share_revisions", ("owner_id", "recipient_id", "kind"), (("owner_id", "owner_uuid", False), ("recipient_id", "recipient_uuid", False))),
    ("meetups", "meetup_spots", ("owner_id", "friend_id"), (("owner_id", "owner_uuid", False), ("friend_id", "friend_uuid", False))),
)


def upgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    users = "users.users" if postgres else "users"
    for schema, table, keys, references in TABLES:
        namespace = schema if postgres else None
        qualified = f"{schema}.{table}" if postgres else table
        trigger = f"trg_{table}_account_uuids"
        function = f"{schema}.sync_{table}_account_uuids"
        for legacy, stable, nullable in references:
            op.add_column(table, sa.Column(stable, sa.Uuid(), nullable=True), schema=namespace)
            op.execute(f"UPDATE {qualified} SET {stable} = (SELECT stable_id FROM {users} WHERE id = {qualified}.{legacy}) WHERE {legacy} IS NOT NULL")
            if postgres:
                if nullable:
                    op.create_check_constraint(f"ck_{table}_{stable}_presence", table, f"({legacy} IS NULL) = ({stable} IS NULL)", schema=schema)
                else:
                    op.alter_column(table, stable, existing_type=sa.Uuid(), nullable=False, schema=schema)
        watched = ", ".join(column for legacy, stable, _ in references for column in (legacy, stable))
        if postgres:
            statements = []
            for legacy, stable, nullable in references:
                invalid = f"NEW.{stable} IS NULL" if not nullable else f"NEW.{legacy} IS NOT NULL AND NEW.{stable} IS NULL"
                statements.append(f"""
                    SELECT stable_id INTO NEW.{stable} FROM users.users WHERE id = NEW.{legacy};
                    IF {invalid} THEN
                        RAISE EXCEPTION 'Unknown account reference' USING ERRCODE = '23503';
                    END IF;
                """)
            body = "\n".join(statements)
            op.execute(f"""
                CREATE FUNCTION {function}() RETURNS trigger LANGUAGE plpgsql
                SET search_path = pg_catalog, pg_temp AS $$
                BEGIN
                    {body}
                    RETURN NEW;
                END;
                $$
            """)
            op.execute(f"CREATE TRIGGER {trigger} BEFORE INSERT OR UPDATE OF {watched} ON {qualified} FOR EACH ROW EXECUTE FUNCTION {function}()")
        else:
            expected = {stable: f"(SELECT stable_id FROM users WHERE id = NEW.{legacy})" for legacy, stable, _ in references}
            guards = []
            for legacy, stable, nullable in references:
                invalid = f"{expected[stable]} IS NULL"
                if nullable:
                    invalid = f"NEW.{legacy} IS NOT NULL AND {invalid}"
                guards.append(f"SELECT CASE WHEN {invalid} THEN RAISE(ABORT, 'Unknown account reference') END;")
            checks = "\n".join(guards)
            assignments = ", ".join(f"{stable} = {value}" for stable, value in expected.items())
            identity = " AND ".join(f"{key} IS NEW.{key}" for key in keys)
            differs = " OR ".join(f"{stable} IS NOT {value}" for stable, value in expected.items())
            for event, suffix in (("INSERT", "insert"), (f"UPDATE OF {watched}", "update")):
                op.execute(f"""
                    CREATE TRIGGER {trigger}_{suffix} AFTER {event} ON {table}
                    BEGIN
                        {checks}
                        UPDATE {table} SET {assignments} WHERE {identity} AND ({differs});
                    END
                """)
            # Validate every backfilled record, including orphaned legacy references.
            stable = references[0][1]
            op.execute(f"UPDATE {table} SET {stable} = {stable}")


def downgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    for schema, table, _keys, references in reversed(TABLES):
        namespace = schema if postgres else None
        trigger = f"trg_{table}_account_uuids"
        if postgres:
            op.execute(f"DROP TRIGGER {trigger} ON {schema}.{table}")
            op.execute(f"DROP FUNCTION {schema}.sync_{table}_account_uuids()")
        else:
            op.execute(f"DROP TRIGGER {trigger}_insert")
            op.execute(f"DROP TRIGGER {trigger}_update")
        for _legacy, stable, nullable in reversed(references):
            if postgres and nullable:
                op.drop_constraint(f"ck_{table}_{stable}_presence", table, type_="check", schema=schema)
            op.drop_column(table, stable, schema=namespace)
