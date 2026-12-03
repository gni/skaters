"""Add account-owned skatepark favorites."""

from alembic import op
import sqlalchemy as sa

revision = "a1c6e9d42f70"
down_revision = "c2f7a91e4b60"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "favorite_parks",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("park_id", sa.Integer(), sa.ForeignKey("skateparks.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_index("ix_favorite_parks_park_id", "favorite_parks", ["park_id"])


def downgrade():
    op.drop_index("ix_favorite_parks_park_id", table_name="favorite_parks")
    op.drop_table("favorite_parks")
