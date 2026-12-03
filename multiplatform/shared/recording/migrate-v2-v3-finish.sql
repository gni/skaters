DROP TABLE ride_points;
-- statement
DROP TABLE ride_drafts;
-- statement
ALTER TABLE ride_drafts_v3 RENAME TO ride_drafts;
-- statement
ALTER TABLE ride_points_v3 RENAME TO ride_points;
-- statement
CREATE UNIQUE INDEX one_active_ride ON ride_drafts (state) WHERE state = 'recording';
-- statement
CREATE INDEX ride_drafts_by_owner ON ride_drafts (credential_scope, owner_account_uuid, started_at DESC, ride_id);
-- statement
CREATE TRIGGER validate_ride_point_insert
BEFORE INSERT ON ride_points
BEGIN
    SELECT RAISE(ABORT, 'Ride is not recording')
    WHERE NOT EXISTS (
        SELECT 1 FROM ride_drafts
        WHERE ride_id = NEW.ride_id AND state = 'recording' AND started_at <= NEW.recorded_at
    );
    SELECT RAISE(ABORT, 'Invalid ride point sequence')
    WHERE NEW.sequence != COALESCE((SELECT MAX(sequence) + 1 FROM ride_points WHERE ride_id = NEW.ride_id), 0);
    SELECT RAISE(ABORT, 'Ride point time must increase')
    WHERE NEW.recorded_at <= COALESCE((SELECT MAX(recorded_at) FROM ride_points WHERE ride_id = NEW.ride_id), 0);
END;
-- statement
CREATE TRIGGER immutable_ride_point
BEFORE UPDATE ON ride_points
BEGIN
    SELECT RAISE(ABORT, 'Ride points are immutable');
END;
-- statement
CREATE TRIGGER validate_ride_update
BEFORE UPDATE ON ride_drafts
BEGIN
    SELECT RAISE(ABORT, 'Ride ownership and identity are immutable')
    WHERE NEW.ride_id != OLD.ride_id
       OR NEW.credential_scope != OLD.credential_scope
       OR NEW.owner_account_uuid != OLD.owner_account_uuid
       OR NEW.started_at != OLD.started_at;
    SELECT RAISE(ABORT, 'Invalid ride revision')
    WHERE NEW.revision <= OLD.revision OR NEW.updated_at < OLD.updated_at;
    SELECT RAISE(ABORT, 'Stopped rides cannot resume')
    WHERE OLD.state = 'stopped' AND (
        NEW.state != OLD.state OR NEW.stopped_at IS NOT OLD.stopped_at OR NEW.stop_reason IS NOT OLD.stop_reason
    );
    SELECT RAISE(ABORT, 'Frozen upload cannot be changed')
    WHERE OLD.frozen_payload IS NOT NULL AND (
        NEW.frozen_payload IS NOT OLD.frozen_payload OR NEW.title != OLD.title
    );
    SELECT RAISE(ABORT, 'Ride stop time precedes recorded points')
    WHERE NEW.stopped_at IS NOT NULL AND EXISTS (
        SELECT 1 FROM ride_points WHERE ride_id = NEW.ride_id AND recorded_at > NEW.stopped_at
    );
END;
-- statement
CREATE TRIGGER enforce_ride_draft_capacity
BEFORE INSERT ON ride_drafts
BEGIN
    SELECT RAISE(ABORT, 'Account recording capacity reached')
    WHERE (SELECT COUNT(*) FROM ride_drafts WHERE credential_scope = NEW.credential_scope AND owner_account_uuid = NEW.owner_account_uuid) >= 10;
    SELECT RAISE(ABORT, 'Installation recording capacity reached')
    WHERE (SELECT COUNT(*) FROM ride_drafts) >= 100;
END;
