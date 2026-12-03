import sqlalchemy as sa
from alembic import op

revision = '19c2e56b7a41'
down_revision = '6be03c71fa92'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'security_audit_events',
        sa.Column('id', sa.String(32), primary_key=True),
        sa.Column('occurred_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('action', sa.String(48), nullable=False),
        sa.Column('request_id', sa.String(32), nullable=False),
        sa.Column('actor_id', sa.BigInteger()),
        sa.Column('target_id', sa.BigInteger()),
    )
    if op.get_context().dialect.name == 'postgresql':
        op.execute("""DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'skaters_runtime') THEN
                REVOKE ALL ON TABLE public.security_audit_events FROM skaters_runtime;
                GRANT INSERT ON TABLE public.security_audit_events TO skaters_runtime;
            END IF;
        END $$;""")


def downgrade():
    op.drop_table('security_audit_events')
