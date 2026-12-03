"""Track spent refresh-token digests for session replay revocation."""

from alembic import op
import sqlalchemy as sa

revision = "c43ad21f8e67"
down_revision = "b29e76c03f41"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "spent_refresh_tokens",
        sa.Column("session_id", sa.String(64), sa.ForeignKey("auth_sessions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("spent_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("spent_refresh_tokens")
