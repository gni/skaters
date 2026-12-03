"""Add private guardian links for younger skaters."""

import sqlalchemy as sa
from alembic import op

revision = "63cbbcc8e9a4"
down_revision = "92d16a4aeb20"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("is_youth", sa.Boolean(), server_default="0", nullable=False))
    op.create_table(
        "guardian_links",
        sa.Column("skater_id", sa.Integer(), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("guardian_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("invite_digest", sa.String(64), unique=True, nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("confirmed", sa.Boolean(), server_default="0", nullable=False),
        sa.Column("shared_check_in_id", sa.Integer(), sa.ForeignKey("check_ins.id"), nullable=True),
    )
    op.create_index("ix_guardian_links_guardian_id", "guardian_links", ["guardian_id"])


def downgrade() -> None:
    op.drop_table("guardian_links")
    op.drop_column("users", "is_youth")
