"""Introduce stable UUID identities without replacing existing integer IDs."""

import sqlalchemy as sa
from alembic import op

revision = "2c7a61e94b35"
down_revision = "8f14c26b9e30"
branch_labels = None
depends_on = None

TARGETS = (("users", "users"), ("skateparks", "check_ins"))

# SQLAlchemy Uuid stores 32 hexadecimal characters on SQLite.
# Generate RFC 4122 version-4 UUIDs with the correct variant bits.
SQLITE_UUID = (
    "lower(hex(randomblob(4)) || hex(randomblob(2)) || "
    "'4' || substr(hex(randomblob(2)), 2) || "
    "substr('89ab', (random() & 3) + 1, 1) || "
    "substr(hex(randomblob(2)), 2) || hex(randomblob(6)))"
)


def upgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    for schema, table in TARGETS:
        namespace = schema if postgres else None
        qualified = f"{schema}.{table}" if postgres else table
        op.add_column(table, sa.Column("stable_id", sa.Uuid(), nullable=True), schema=namespace)
        if postgres:
            op.execute(f"ALTER TABLE {qualified} ALTER COLUMN stable_id SET DEFAULT pg_catalog.gen_random_uuid()")
            op.execute(f"UPDATE {qualified} SET stable_id = pg_catalog.gen_random_uuid() WHERE stable_id IS NULL")
            op.alter_column(table, "stable_id", existing_type=sa.Uuid(), nullable=False, schema=schema)
        else:
            op.execute(f"UPDATE {table} SET stable_id = {SQLITE_UUID} WHERE stable_id IS NULL")
            op.execute(f"""
                CREATE TRIGGER trg_{table}_stable_id_insert
                AFTER INSERT ON {table}
                WHEN NEW.stable_id IS NULL
                BEGIN
                    UPDATE {table} SET stable_id = {SQLITE_UUID} WHERE id = NEW.id;
                END
            """)
            op.execute(f"""
                CREATE TRIGGER trg_{table}_stable_id_not_null
                BEFORE UPDATE OF stable_id ON {table}
                WHEN NEW.stable_id IS NULL
                BEGIN
                    SELECT RAISE(ABORT, 'stable_id cannot be null');
                END
            """)
        op.create_index(f"ux_{table}_stable_id", table, ["stable_id"], unique=True, schema=namespace)


def downgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    for schema, table in reversed(TARGETS):
        namespace = schema if postgres else None
        if not postgres:
            op.execute(f"DROP TRIGGER trg_{table}_stable_id_insert")
            op.execute(f"DROP TRIGGER trg_{table}_stable_id_not_null")
        op.drop_index(f"ux_{table}_stable_id", table_name=table, schema=namespace)
        op.drop_column(table, "stable_id", schema=namespace)
