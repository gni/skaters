"""Private account abuse reports with immutable account identities."""

import sqlalchemy as sa
from alembic import op

revision = 'ca641e83f725'
down_revision = 'b9d53f82e714'
branch_labels = None
depends_on = None

TABLE = 'account_abuse_reports'


def upgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    schema = 'friends' if postgres else None
    account_table = 'users.users.id' if postgres else 'users.id'
    op.create_table(
        TABLE,
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('reporter_id', sa.Integer(), sa.ForeignKey(account_table, ondelete='CASCADE'), nullable=False),
        sa.Column('reporter_uuid', sa.Uuid(), nullable=False),
        sa.Column('target_id', sa.Integer(), sa.ForeignKey(account_table, ondelete='CASCADE'), nullable=False),
        sa.Column('target_uuid', sa.Uuid(), nullable=False),
        sa.Column('category', sa.String(24), nullable=False),
        sa.Column('note', sa.String(500), nullable=True),
        sa.Column('reported_username', sa.String(200), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint('reporter_id <> target_id AND reporter_uuid <> target_uuid', name='ck_account_reports_no_self'),
        sa.CheckConstraint("category IN ('abusive_username', 'friend_request_spam')", name='ck_account_reports_category'),
        schema=schema,
        sqlite_autoincrement=True,
    )
    op.create_index('ux_account_reports_pair', TABLE, ['reporter_uuid', 'target_uuid'], unique=True, schema=schema)
    op.create_index('ix_account_reports_reporter', TABLE, ['reporter_id'], schema=schema)
    op.create_index('ix_account_reports_target', TABLE, ['target_id'], schema=schema)
    if postgres:
        op.execute('''CREATE FUNCTION friends.validate_account_abuse_report_identity() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM users.users AS u WHERE u.id = NEW.reporter_id AND u.stable_id = NEW.reporter_uuid)
                   OR NOT EXISTS (SELECT 1 FROM users.users AS u WHERE u.id = NEW.target_id AND u.stable_id = NEW.target_uuid) THEN
                    RAISE EXCEPTION 'Invalid abuse report account identity' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END; $$''')
        op.execute('''CREATE TRIGGER trg_account_abuse_reports_account_uuids_validate
            BEFORE INSERT OR UPDATE OF reporter_id, reporter_uuid, target_id, target_uuid ON friends.account_abuse_reports
            FOR EACH ROW EXECUTE FUNCTION friends.validate_account_abuse_report_identity()''')
        op.execute('''DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'skaters_runtime') THEN
                GRANT SELECT, INSERT, DELETE ON friends.account_abuse_reports TO skaters_runtime;
                GRANT USAGE ON SEQUENCE friends.account_abuse_reports_id_seq TO skaters_runtime;
                GRANT SELECT (id, occurred_at, action) ON admin.security_audit_events TO skaters_runtime;
            END IF;
        END $$''')
    else:
        for event, suffix in (('INSERT', 'insert'), ('UPDATE OF reporter_id, reporter_uuid, target_id, target_uuid', 'update')):
            op.execute(f'''CREATE TRIGGER trg_account_abuse_reports_account_uuids_validate_{suffix}
                BEFORE {event} ON account_abuse_reports FOR EACH ROW
                WHEN NOT EXISTS (SELECT 1 FROM users AS u WHERE u.id = NEW.reporter_id AND u.stable_id = NEW.reporter_uuid)
                  OR NOT EXISTS (SELECT 1 FROM users AS u WHERE u.id = NEW.target_id AND u.stable_id = NEW.target_uuid)
                BEGIN SELECT RAISE(ABORT, 'Invalid abuse report account identity'); END''')


def downgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    op.drop_table(TABLE, schema='friends' if postgres else None)
    if postgres:
        op.execute('DROP FUNCTION friends.validate_account_abuse_report_identity()')
        op.execute('''DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'skaters_runtime') THEN
                REVOKE SELECT (id, occurred_at, action) ON admin.security_audit_events FROM skaters_runtime;
            END IF;
        END $$''')
