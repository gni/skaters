"""Add free rides after the original profile migration."""

from alembic import op
import sqlalchemy as sa

revision = "f5f56a07f3da"
down_revision = "5b03858e9058"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "free_rides",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("title", sa.String(), nullable=True),
        sa.Column("start_time", sa.DateTime(timezone=True), nullable=False),
        sa.Column("end_time", sa.DateTime(timezone=True), nullable=False),
        sa.Column("duration_seconds", sa.Integer(), nullable=False),
        sa.Column("distance_meters", sa.Float(), nullable=False),
        sa.Column("average_speed_kmh", sa.Float(), nullable=False),
        sa.Column("path_data", sa.JSON(), nullable=False),
    )
    op.create_index("ix_free_rides_id", "free_rides", ["id"])


def downgrade() -> None:
    op.drop_index("ix_free_rides_id", table_name="free_rides")
    op.drop_table("free_rides")
