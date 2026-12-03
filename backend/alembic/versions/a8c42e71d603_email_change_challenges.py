"""Add expiring, session-bound email change challenges and encrypted delivery."""

import sqlalchemy as sa
from alembic import op

revision = 'a8c42e71d603'
down_revision = 'f7b31d82a609'
branch_labels = None
depends_on = None

TABLE = 'email_change_challenges'


def upgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    schema = 'auth' if postgres else None
    users = 'users.users' if postgres else 'users'
    sessions = 'auth.auth_sessions' if postgres else 'auth_sessions'
    op.create_table(
        TABLE,
        sa.Column('user_id', sa.Integer(), sa.ForeignKey(f'{users}.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('user_uuid', sa.Uuid(), nullable=False),
        sa.Column('session_id', sa.String(64), sa.ForeignKey(f'{sessions}.id', ondelete='CASCADE'), nullable=False),
        sa.Column('original_email', sa.String(), nullable=False),
        sa.Column('email', sa.String(), nullable=False),
        sa.Column('token_digest', sa.String(64), nullable=False, unique=True),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('delivery_payload', sa.Text(), nullable=True),
        sa.Column('delivery_due_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('delivery_attempts', sa.Integer(), nullable=True),
        schema=schema,
    )
    for column in ('session_id', 'expires_at', 'delivery_due_at'):
        op.create_index(f'ix_{TABLE}_{column}', TABLE, [column], schema=schema)
    if postgres:
        op.execute('''CREATE FUNCTION auth.validate_email_change_identity() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM users.users AS u
                    JOIN auth.auth_sessions AS s ON s.user_id = u.id AND s.user_uuid = u.stable_id
                    WHERE u.id = NEW.user_id AND u.stable_id = NEW.user_uuid AND s.id = NEW.session_id
                ) THEN
                    RAISE EXCEPTION 'Invalid email change account or session identity' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END; $$''')
        op.execute('''CREATE TRIGGER trg_email_change_challenges_account_uuids_validate
            BEFORE INSERT OR UPDATE OF user_id, user_uuid, session_id ON auth.email_change_challenges
            FOR EACH ROW EXECUTE FUNCTION auth.validate_email_change_identity()''')
        op.execute('''DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'skaters_runtime') THEN
                GRANT SELECT, INSERT, UPDATE, DELETE ON auth.email_change_challenges TO skaters_runtime;
            END IF;
        END $$''')
    else:
        for operation in ('insert', 'update'):
            event = 'INSERT' if operation == 'insert' else 'UPDATE OF user_id, user_uuid, session_id'
            op.execute(f'''CREATE TRIGGER trg_email_change_challenges_account_uuids_validate_{operation}
                BEFORE {event} ON email_change_challenges
                FOR EACH ROW WHEN NOT EXISTS (
                    SELECT 1 FROM users AS u
                    JOIN auth_sessions AS s ON s.user_id = u.id AND s.user_uuid = u.stable_id
                    WHERE u.id = NEW.user_id AND u.stable_id = NEW.user_uuid AND s.id = NEW.session_id
                ) BEGIN
                    SELECT RAISE(ABORT, 'Invalid email change account or session identity');
                END''')
        # SQLite development connections may not enable foreign-key cascades.
        # Erase challenges whenever their owning session is removed anyway.
        op.execute('''CREATE TRIGGER trg_auth_sessions_erase_email_change
            AFTER DELETE ON auth_sessions FOR EACH ROW BEGIN
                DELETE FROM email_change_challenges WHERE session_id = OLD.id;
            END''')


def downgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    schema = 'auth' if postgres else None
    if not postgres:
        op.execute('DROP TRIGGER trg_auth_sessions_erase_email_change')
    op.drop_table(TABLE, schema=schema)
    if postgres:
        op.execute('DROP FUNCTION auth.validate_email_change_identity()')
