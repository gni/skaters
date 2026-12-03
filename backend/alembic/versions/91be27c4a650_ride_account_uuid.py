"""Add stable account ownership to saved rides."""

import sqlalchemy as sa
from alembic import op

revision = "91be27c4a650"
down_revision = "6d91c4e82a70"
branch_labels = None
depends_on = None


def upgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    schema = "rides" if postgres else None
    rides = "rides.free_rides" if postgres else "free_rides"
    users = "users.users" if postgres else "users"
    op.add_column("free_rides", sa.Column("user_uuid", sa.Uuid(), nullable=True), schema=schema)
    op.execute(f"UPDATE {rides} SET user_uuid = (SELECT stable_id FROM {users} WHERE id = {rides}.user_id)")
    if postgres:
        op.alter_column("free_rides", "user_uuid", existing_type=sa.Uuid(), nullable=False, schema=schema)
    else:
        for event, suffix in (("INSERT", "insert"), ("UPDATE OF user_uuid", "update")):
            op.execute(f"""
                CREATE TRIGGER trg_free_rides_user_uuid_{suffix}
                BEFORE {event} ON free_rides
                WHEN NEW.user_uuid IS NULL
                BEGIN
                    SELECT RAISE(ABORT, 'Ride account UUID required');
                END
            """)
        # Fail the migration if any existing account reference could not be resolved.
        op.execute("UPDATE free_rides SET user_uuid = NULL WHERE user_uuid IS NULL")
    op.create_index("ix_free_rides_user_uuid_id", "free_rides", ["user_uuid", "id"], schema=schema)
    op.create_index("ux_free_rides_user_uuid_client_ride_id", "free_rides", ["user_uuid", "client_ride_id"], unique=True, schema=schema)


def downgrade() -> None:
    postgres = op.get_context().dialect.name == "postgresql"
    schema = "rides" if postgres else None
    if not postgres:
        op.execute("DROP TRIGGER trg_free_rides_user_uuid_insert")
        op.execute("DROP TRIGGER trg_free_rides_user_uuid_update")
    op.drop_index("ux_free_rides_user_uuid_client_ride_id", table_name="free_rides", schema=schema)
    op.drop_index("ix_free_rides_user_uuid_id", table_name="free_rides", schema=schema)
    op.drop_column("free_rides", "user_uuid", schema=schema)
