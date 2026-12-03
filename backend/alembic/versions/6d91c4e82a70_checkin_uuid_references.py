"""Backfill stable check-in references while retaining legacy integer references."""

import sqlalchemy as sa
from alembic import op

revision = "6d91c4e82a70"
down_revision = "2c7a61e94b35"
branch_labels = None
depends_on = None

REFERENCES = (
    ("users", "profiles", "id", "last_check_in_id", "last_check_in_uuid"),
    ("guardians", "guardian_links", "skater_id", "shared_check_in_id", "shared_check_in_uuid"),
)
IDENTITIES = (("users", "users"), ("skateparks", "check_ins"))


def upgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    if postgres:
        op.execute("""
            CREATE FUNCTION users.prevent_stable_identity_change()
            RETURNS trigger LANGUAGE plpgsql
            SET search_path = pg_catalog, pg_temp AS $$
            BEGIN
                IF NEW.stable_id IS DISTINCT FROM OLD.stable_id THEN
                    RAISE EXCEPTION 'Stable identity cannot change' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END;
            $$
        """)
    for schema, table in IDENTITIES:
        if postgres:
            op.execute(f"""
                CREATE TRIGGER trg_{table}_stable_id_immutable
                BEFORE UPDATE OF stable_id ON {schema}.{table}
                FOR EACH ROW EXECUTE FUNCTION users.prevent_stable_identity_change()
            """)
        else:
            op.execute(f"""
                CREATE TRIGGER trg_{table}_stable_id_immutable
                BEFORE UPDATE OF stable_id ON {table}
                WHEN OLD.stable_id IS NOT NULL AND NEW.stable_id IS NOT OLD.stable_id
                BEGIN
                    SELECT RAISE(ABORT, 'Stable identity cannot change');
                END
            """)

    for schema, table, key, legacy, stable in REFERENCES:
        namespace = schema if postgres else None
        qualified = f"{schema}.{table}" if postgres else table
        visits = "skateparks.check_ins" if postgres else "check_ins"
        index = f"ix_{table}_{stable}"
        trigger = f"trg_{table}_{stable}"
        function = f"{schema}.sync_{table}_{stable}"
        op.add_column(table, sa.Column(stable, sa.Uuid(), nullable=True), schema=namespace)
        op.execute(f"""
            UPDATE {qualified}
            SET {stable} = (SELECT stable_id FROM {visits} WHERE id = {qualified}.{legacy})
            WHERE {legacy} IS NOT NULL
        """)
        op.create_index(index, table, [stable], schema=namespace)
        if postgres:
            op.create_check_constraint(
                f"ck_{table}_{stable}_presence", table,
                f"({legacy} IS NULL) = ({stable} IS NULL)", schema=schema,
            )
            op.execute(f"""
                CREATE FUNCTION {function}()
                RETURNS trigger LANGUAGE plpgsql
                SET search_path = pg_catalog, pg_temp AS $$
                BEGIN
                    NEW.{stable} := NULL;
                    IF NEW.{legacy} IS NOT NULL THEN
                        SELECT stable_id INTO NEW.{stable}
                        FROM skateparks.check_ins WHERE id = NEW.{legacy};
                        IF NEW.{stable} IS NULL THEN
                            RAISE EXCEPTION 'Unknown check-in reference' USING ERRCODE = '23503';
                        END IF;
                    END IF;
                    RETURN NEW;
                END;
                $$
            """)
            op.execute(f"""
                CREATE TRIGGER {trigger}
                BEFORE INSERT OR UPDATE OF {legacy}, {stable} ON {qualified}
                FOR EACH ROW EXECUTE FUNCTION {function}()
            """)
        else:
            expected = f"(SELECT stable_id FROM check_ins WHERE id = NEW.{legacy})"
            for event, suffix in (("INSERT", "insert"), (f"UPDATE OF {legacy}, {stable}", "update")):
                op.execute(f"""
                    CREATE TRIGGER {trigger}_{suffix}
                    AFTER {event} ON {table}
                    BEGIN
                        SELECT CASE WHEN NEW.{legacy} IS NOT NULL AND {expected} IS NULL
                            THEN RAISE(ABORT, 'Unknown check-in reference') END;
                        UPDATE {table} SET {stable} = {expected}
                        WHERE {key} = NEW.{key} AND {stable} IS NOT {expected};
                    END
                """)
            # Detect invalid legacy rows instead of silently preserving an orphan.
            op.execute(f"UPDATE {table} SET {stable} = {stable} WHERE {legacy} IS NOT NULL AND {stable} IS NULL")


def downgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    for schema, table, _key, _legacy, stable in reversed(REFERENCES):
        namespace = schema if postgres else None
        trigger = f"trg_{table}_{stable}"
        if postgres:
            op.execute(f"DROP TRIGGER {trigger} ON {schema}.{table}")
            op.execute(f"DROP FUNCTION {schema}.sync_{table}_{stable}()")
            op.drop_constraint(f"ck_{table}_{stable}_presence", table, type_="check", schema=schema)
        else:
            op.execute(f"DROP TRIGGER {trigger}_insert")
            op.execute(f"DROP TRIGGER {trigger}_update")
        op.drop_index(f"ix_{table}_{stable}", table_name=table, schema=namespace)
        op.drop_column(table, stable, schema=namespace)
    for schema, table in reversed(IDENTITIES):
        qualified = f"{schema}.{table}" if postgres else table
        op.execute(f"DROP TRIGGER trg_{table}_stable_id_immutable" + (f" ON {qualified}" if postgres else ""))
    if postgres:
        op.execute("DROP FUNCTION users.prevent_stable_identity_change()")
