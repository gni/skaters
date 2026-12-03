"""Enforce a pending database default for skatepark moderation."""

import sqlalchemy as sa
from alembic import op

revision = "e091d5c7a20f"
down_revision = "d3a50be8c214"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE skateparks SET status = 'pending' WHERE status IS NULL")
    with op.batch_alter_table("skateparks") as batch_op:
        batch_op.alter_column(
            "status",
            existing_type=sa.Enum("pending", "verified", name="skateparkstatus"),
            nullable=False,
            server_default=sa.text("'pending'"),
        )


def downgrade() -> None:
    with op.batch_alter_table("skateparks") as batch_op:
        batch_op.alter_column(
            "status",
            existing_type=sa.Enum("pending", "verified", name="skateparkstatus"),
            nullable=True,
            server_default=None,
        )
