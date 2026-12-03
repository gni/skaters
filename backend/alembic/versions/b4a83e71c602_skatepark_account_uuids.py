"""Add stable account ownership to skatepark records and logbook aggregates."""

import sqlalchemy as sa
from alembic import op

revision = "b4a83e71c602"
down_revision = "91be27c4a650"
branch_labels = None
depends_on = None

REFERENCES = (
    ("skateparks", "created_by_user_id", "created_by_user_uuid", True),
    ("check_ins", "user_id", "user_uuid", False),
    ("favorite_parks", "user_id", "user_uuid", False),
    ("logbook_visits", "user_id", "user_uuid", False),
)

INDEXES = (
    ("ix_skateparks_creator_uuid_status", "skateparks", ["created_by_user_uuid", "status"], False),
    ("ix_check_ins_user_uuid_park", "check_ins", ["user_uuid", "skatepark_id"], False),
    ("ux_favorite_parks_user_uuid_park", "favorite_parks", ["user_uuid", "park_id"], True),
    ("ux_logbook_visits_user_uuid_park", "logbook_visits", ["user_uuid", "skatepark_id"], True),
)


def _logbook_trigger(postgres: bool, *, stable: bool) -> None:
    prefix = "skateparks." if postgres else ""
    table = f"{prefix}logbook_visits"
    alias = "visits" if postgres else "logbook_visits"
    target = f"{table} AS visits" if postgres else table
    columns = "user_id, skatepark_id, visit_count, first_visit, last_visit"
    values = "NEW.user_id, NEW.skatepark_id, 1, NEW.timestamp, NEW.timestamp"
    if stable:
        columns += ", user_uuid"
        values += ", NEW.user_uuid"
    upsert = f"""
        INSERT INTO {target} ({columns}) VALUES ({values})
        ON CONFLICT (user_id, skatepark_id) DO UPDATE SET
            visit_count = {alias}.visit_count + 1,
            first_visit = CASE WHEN {alias}.first_visit IS NULL OR excluded.first_visit < {alias}.first_visit
                THEN excluded.first_visit ELSE {alias}.first_visit END,
            last_visit = CASE WHEN {alias}.last_visit IS NULL OR excluded.last_visit > {alias}.last_visit
                THEN excluded.last_visit ELSE {alias}.last_visit END
    """
    if stable:
        upsert += f" WHERE {alias}.user_uuid = excluded.user_uuid"
    if postgres:
        guard = "IF NOT FOUND THEN RAISE EXCEPTION 'Inconsistent logbook ownership' USING ERRCODE = '23514'; END IF;" if stable else ""
        op.execute(f"""
            CREATE OR REPLACE FUNCTION skateparks.record_logbook_visit()
            RETURNS trigger LANGUAGE plpgsql
            SET search_path = pg_catalog, pg_temp AS $$
            BEGIN
                {upsert};
                {guard}
                RETURN NEW;
            END;
            $$
        """)
    else:
        op.execute("DROP TRIGGER logbook_check_in_insert")
        guard = "SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'Inconsistent logbook ownership') END;" if stable else ""
        op.execute(f"""
            CREATE TRIGGER logbook_check_in_insert AFTER INSERT ON check_ins
            FOR EACH ROW BEGIN
                {upsert};
                {guard}
            END
        """)


def upgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    schema = "skateparks" if postgres else None
    users = "users.users" if postgres else "users"
    if postgres:
        op.execute("LOCK TABLE skateparks.check_ins IN SHARE ROW EXCLUSIVE MODE")
    for table, legacy, stable, nullable in REFERENCES:
        qualified = f"skateparks.{table}" if postgres else table
        op.add_column(table, sa.Column(stable, sa.Uuid(), nullable=True), schema=schema)
        op.execute(f"UPDATE {qualified} SET {stable} = (SELECT stable_id FROM {users} WHERE id = {qualified}.{legacy}) WHERE {legacy} IS NOT NULL")
        if postgres:
            if nullable:
                op.create_check_constraint(f"ck_{table}_{stable}_presence", table, f"({legacy} IS NULL) = ({stable} IS NULL)", schema=schema)
            else:
                op.alter_column(table, stable, existing_type=sa.Uuid(), nullable=False, schema=schema)
        else:
            invalid = f"(NEW.{legacy} IS NULL) <> (NEW.{stable} IS NULL)" if nullable else f"NEW.{stable} IS NULL"
            for event, suffix in (("INSERT", "insert"), (f"UPDATE OF {legacy}, {stable}", "update")):
                op.execute(f"""
                    CREATE TRIGGER trg_{table}_{stable}_{suffix}
                    BEFORE {event} ON {table} WHEN {invalid}
                    BEGIN SELECT RAISE(ABORT, 'Account UUID required'); END
                """)
            op.execute(f"UPDATE {table} SET {stable} = {stable} WHERE {legacy} IS NOT NULL AND {stable} IS NULL")
    for name, table, columns, unique in INDEXES:
        op.create_index(name, table, columns, unique=unique, schema=schema)
    prefix = "skateparks." if postgres else ""
    op.execute(f"CREATE INDEX ix_logbook_visits_uuid_page ON {prefix}logbook_visits (user_uuid, last_visit DESC, skatepark_id)")
    _logbook_trigger(postgres, stable=True)


def downgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    schema = "skateparks" if postgres else None
    _logbook_trigger(postgres, stable=False)
    op.drop_index("ix_logbook_visits_uuid_page", table_name="logbook_visits", schema=schema)
    for name, table, _columns, _unique in reversed(INDEXES):
        op.drop_index(name, table_name=table, schema=schema)
    for table, _legacy, stable, nullable in reversed(REFERENCES):
        if postgres and nullable:
            op.drop_constraint(f"ck_{table}_{stable}_presence", table, type_="check", schema=schema)
        if not postgres:
            op.execute(f"DROP TRIGGER trg_{table}_{stable}_insert")
            op.execute(f"DROP TRIGGER trg_{table}_{stable}_update")
        op.drop_column(table, stable, schema=schema)
