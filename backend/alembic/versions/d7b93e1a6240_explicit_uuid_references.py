"""Retire automatic UUID synchronization in favor of explicit application writes."""

from alembic import op

revision = "d7b93e1a6240"
down_revision = "c8e42b719d60"
branch_labels = None
depends_on = None

# Schema, table, primary key, trigger suffix, target schema/table, references.
GROUPS = (
    ("auth", "auth_sessions", ("id",), "account_uuids", "users", "users", (("user_id", "user_uuid", False),)),
    ("auth", "admin_mfa", ("user_id",), "account_uuids", "users", "users", (("user_id", "user_uuid", False),)),
    ("auth", "email_verification_challenges", ("user_id",), "account_uuids", "users", "users", (("user_id", "user_uuid", False),)),
    ("auth", "password_reset_challenges", ("user_id",), "account_uuids", "users", "users", (("user_id", "user_uuid", False),)),
    ("friends", "friendships", ("id",), "account_uuids", "users", "users", (("requester_id", "requester_uuid", False), ("addressee_id", "addressee_uuid", False))),
    ("friends", "user_blocks", ("blocker_id", "blocked_id"), "account_uuids", "users", "users", (("blocker_id", "blocker_uuid", False), ("blocked_id", "blocked_uuid", False))),
    ("guardians", "guardian_links", ("skater_id",), "account_uuids", "users", "users", (("skater_id", "skater_uuid", False), ("guardian_id", "guardian_uuid", True))),
    ("location", "location_shares", ("id",), "account_uuids", "users", "users", (("sharer_id", "sharer_uuid", False), ("viewer_id", "viewer_uuid", False))),
    ("location", "share_revisions", ("owner_id", "recipient_id", "kind"), "account_uuids", "users", "users", (("owner_id", "owner_uuid", False), ("recipient_id", "recipient_uuid", False))),
    ("meetups", "meetup_spots", ("owner_id", "friend_id"), "account_uuids", "users", "users", (("owner_id", "owner_uuid", False), ("friend_id", "friend_uuid", False))),
    ("users", "profiles", ("id",), "last_check_in_uuid", "skateparks", "check_ins", (("last_check_in_id", "last_check_in_uuid", True),)),
    ("guardians", "guardian_links", ("skater_id",), "shared_check_in_uuid", "skateparks", "check_ins", (("shared_check_in_id", "shared_check_in_uuid", True),)),
)


def _name(schema, table, postgres):
    return f"{schema}.{table}" if postgres else table


def _invalid(target, references, row, postgres):
    comparison = "IS DISTINCT FROM" if postgres else "IS NOT"
    conditions = []
    for legacy, stable, nullable in references:
        expected = f"(SELECT stable_id FROM {target} WHERE id = {row}.{legacy})"
        conditions.append(f"{row}.{stable} {comparison} {expected}")
        if nullable:
            conditions.append(f"({row}.{legacy} IS NOT NULL AND {row}.{stable} IS NULL)")
        else:
            conditions.append(f"{row}.{legacy} IS NULL OR {row}.{stable} IS NULL")
    return " OR ".join(f"({condition})" for condition in conditions)


def _drop(group, postgres, *, validation):
    schema, table, _keys, suffix, _target_schema, _target_table, _references = group
    trigger = f"trg_{table}_{suffix}" + ("_validate" if validation else "")
    function = f"{schema}.{'validate' if validation else 'sync'}_{table}_{suffix}"
    if postgres:
        op.execute(f"DROP TRIGGER {trigger} ON {schema}.{table}")
        op.execute(f"DROP FUNCTION {function}()")
    else:
        op.execute(f"DROP TRIGGER {trigger}_insert")
        op.execute(f"DROP TRIGGER {trigger}_update")


def _install(group, postgres, *, validation):
    schema, table, keys, suffix, target_schema, target_table, references = group
    qualified = _name(schema, table, postgres)
    target = _name(target_schema, target_table, postgres)
    trigger = f"trg_{table}_{suffix}" + ("_validate" if validation else "")
    watched = ", ".join(column for legacy, stable, _ in references for column in (legacy, stable))
    message = f"Explicit UUID reference required: {table}.{suffix}"
    if postgres:
        function = f"{schema}.{'validate' if validation else 'sync'}_{table}_{suffix}"
        if validation:
            invalid = _invalid(target, references, "NEW", True)
            body = f"IF {invalid} THEN RAISE EXCEPTION '{message}' USING ERRCODE = '23514'; END IF;"
        else:
            body = "\n".join(
                f"SELECT stable_id INTO NEW.{stable} FROM {target} WHERE id = NEW.{legacy}; "
                f"IF NEW.{legacy} IS NOT NULL AND NEW.{stable} IS NULL THEN RAISE EXCEPTION 'Unknown reference' USING ERRCODE = '23503'; END IF;"
                for legacy, stable, _nullable in references
            )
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
        for event, operation in (("INSERT", "insert"), (f"UPDATE OF {watched}", "update")):
            if validation:
                invalid = _invalid(target, references, "NEW", False)
                op.execute(f"""
                    CREATE TRIGGER {trigger}_{operation} BEFORE {event} ON {table}
                    WHEN {invalid}
                    BEGIN SELECT RAISE(ABORT, '{message}'); END
                """)
            else:
                expected = {stable: f"(SELECT stable_id FROM {target} WHERE id = NEW.{legacy})" for legacy, stable, _ in references}
                guards = "\n".join(
                    f"SELECT CASE WHEN {'NEW.' + legacy + ' IS NOT NULL AND ' if nullable else ''}{expected[stable]} IS NULL THEN RAISE(ABORT, 'Unknown reference') END;"
                    for legacy, stable, nullable in references
                )
                assignments = ", ".join(f"{stable} = {value}" for stable, value in expected.items())
                identity = " AND ".join(f"{key} IS NEW.{key}" for key in keys)
                differs = " OR ".join(f"{stable} IS NOT {value}" for stable, value in expected.items())
                op.execute(f"""
                    CREATE TRIGGER {trigger}_{operation} AFTER {event} ON {table}
                    BEGIN
                        {guards}
                        UPDATE {table} SET {assignments} WHERE {identity} AND ({differs});
                    END
                """)


def upgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    if postgres:
        tables = {"users.users", "skateparks.check_ins"}
        tables.update(f"{group[0]}.{group[1]}" for group in GROUPS)
        op.execute(f"LOCK TABLE {', '.join(sorted(tables))} IN SHARE ROW EXCLUSIVE MODE")
    else:
        op.execute("CREATE TEMP TABLE uuid_reference_preflight (violations INTEGER CHECK (violations = 0))")
    for schema, table, _keys, suffix, target_schema, target_table, references in GROUPS:
        qualified = _name(schema, table, postgres)
        target = _name(target_schema, target_table, postgres)
        invalid = _invalid(target, references, "source", postgres)
        query = f"SELECT 1 FROM {qualified} AS source WHERE {invalid}"
        if postgres:
            op.execute(f"DO $$ BEGIN IF EXISTS ({query}) THEN RAISE EXCEPTION 'Inconsistent UUID references: {table}.{suffix}'; END IF; END; $$")
        else:
            op.execute(f"INSERT INTO uuid_reference_preflight SELECT CASE WHEN EXISTS ({query}) THEN 1 ELSE 0 END")
    if not postgres:
        op.execute("DROP TABLE temp.uuid_reference_preflight")
    for group in GROUPS:
        _drop(group, postgres, validation=False)
        _install(group, postgres, validation=True)


def downgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    for group in reversed(GROUPS):
        _drop(group, postgres, validation=True)
        _install(group, postgres, validation=False)
