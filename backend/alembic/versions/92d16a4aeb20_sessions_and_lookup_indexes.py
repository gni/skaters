"""Add revocable authentication sessions and lookup indexes."""

from alembic import op
import sqlalchemy as sa

revision = "92d16a4aeb20"
down_revision = "f5f56a07f3da"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_sessions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_auth_sessions_user_id", "auth_sessions", ["user_id"])
    op.create_index("ix_auth_sessions_expires_at", "auth_sessions", ["expires_at"])
    op.create_index("ix_free_rides_user_id_id", "free_rides", ["user_id", "id"])
    op.create_index("ix_skateparks_status_lat_lon", "skateparks", ["status", "latitude", "longitude"])
    op.create_index("ix_check_ins_user_park", "check_ins", ["user_id", "skatepark_id"])


def downgrade() -> None:
    op.drop_index("ix_check_ins_user_park", table_name="check_ins")
    op.drop_index("ix_skateparks_status_lat_lon", table_name="skateparks")
    op.drop_index("ix_free_rides_user_id_id", table_name="free_rides")
    op.drop_index("ix_auth_sessions_expires_at", table_name="auth_sessions")
    op.drop_index("ix_auth_sessions_user_id", table_name="auth_sessions")
    op.drop_table("auth_sessions")
