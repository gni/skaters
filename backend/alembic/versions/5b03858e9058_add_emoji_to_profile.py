"""add emoji to profile

Revision ID: 5b03858e9058
Revises: d32f2378c938
Create Date: 2025-07-20 02:11:02.330053

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '5b03858e9058'
down_revision: Union[str, None] = 'd32f2378c938'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column('profiles', sa.Column('marker_emoji', sa.String(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('profiles', 'marker_emoji')
