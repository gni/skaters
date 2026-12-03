import sqlalchemy as sa
from alembic import op

revision = 'e71c9a2b45d0'
down_revision = 'a14c8f63e2b7'
branch_labels = None
depends_on = None


def upgrade():
    postgres = op.get_bind().dialect.name == 'postgresql'
    if postgres:
        op.execute('LOCK TABLE check_ins IN SHARE ROW EXCLUSIVE MODE')
    op.create_table(
        'logbook_visits',
        sa.Column('user_id', sa.Integer, sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('skatepark_id', sa.Integer, sa.ForeignKey('skateparks.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('visit_count', sa.Integer, nullable=False),
        sa.Column('first_visit', sa.DateTime(timezone=True)),
        sa.Column('last_visit', sa.DateTime(timezone=True)),
    )
    op.execute('CREATE INDEX ix_logbook_visits_page ON logbook_visits (user_id, last_visit DESC, skatepark_id)')
    insert = 'INSERT INTO logbook_visits (user_id, skatepark_id, visit_count, first_visit, last_visit)'
    op.execute(f'{insert} SELECT user_id, skatepark_id, COUNT(*), MIN(timestamp), MAX(timestamp) FROM check_ins GROUP BY user_id, skatepark_id')
    upsert = f'''{insert} VALUES (NEW.user_id, NEW.skatepark_id, 1, NEW.timestamp, NEW.timestamp)
        ON CONFLICT (user_id, skatepark_id) DO UPDATE SET
            visit_count = logbook_visits.visit_count + 1,
            first_visit = CASE WHEN logbook_visits.first_visit IS NULL OR excluded.first_visit < logbook_visits.first_visit
                THEN excluded.first_visit ELSE logbook_visits.first_visit END,
            last_visit = CASE WHEN logbook_visits.last_visit IS NULL OR excluded.last_visit > logbook_visits.last_visit
                THEN excluded.last_visit ELSE logbook_visits.last_visit END'''
    trigger = 'CREATE TRIGGER logbook_check_in_insert AFTER INSERT ON check_ins FOR EACH ROW'
    if postgres:
        op.execute(f'CREATE FUNCTION record_logbook_visit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN {upsert}; RETURN NEW; END; $$')
        op.execute(f'{trigger} EXECUTE FUNCTION record_logbook_visit()')
    else:
        op.execute(f'{trigger} BEGIN {upsert}; END')


def downgrade():
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('DROP TRIGGER logbook_check_in_insert ON check_ins')
        op.execute('DROP FUNCTION record_logbook_visit()')
    else:
        op.execute('DROP TRIGGER logbook_check_in_insert')
    op.drop_table('logbook_visits')
