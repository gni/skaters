"""Record verified email ownership without marking existing accounts verified."""

from alembic import op
import sqlalchemy as sa


revision = '87c21ad46e03'
down_revision = '6be50f1c42d9'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('users', sa.Column('email_verified_at', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column('users', 'email_verified_at')
