"""Store each user's private map country preference."""
from alembic import op
import sqlalchemy as sa

revision = 'a7d12f6e4c83'
down_revision = 'b3a145c09e72'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('profiles', sa.Column('country_code', sa.String(2), nullable=True))


def downgrade() -> None:
    op.drop_column('profiles', 'country_code')
