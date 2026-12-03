from alembic import op
import sqlalchemy as sa

revision = 'f70bd651c9a4'
down_revision = 'e714b2f60a39'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'admin_mfa',
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('encrypted_secret', sa.String(), nullable=False),
        sa.Column('last_used_step', sa.Integer(), nullable=False),
    )
    op.add_column('auth_sessions', sa.Column('admin_mfa_verified', sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade():
    op.drop_column('auth_sessions', 'admin_mfa_verified')
    op.drop_table('admin_mfa')
