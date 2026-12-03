"""Add a nullable refresh-token digest to auth sessions."""

from alembic import op
import sqlalchemy as sa

revision = "b29e76c03f41"
down_revision = "a1c6e9d42f70"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("auth_sessions", sa.Column("refresh_token_hash", sa.String(64), nullable=True))


def downgrade():
    op.drop_column("auth_sessions", "refresh_token_hash")
