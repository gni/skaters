-- Native ride database migration from version 1 to version 2.
-- Execute only inside a single trusted transaction with foreign keys enabled.
-- The migration caller owns validation, rollback and user_version.

CREATE TABLE ride_drafts_v2 (
    ride_id TEXT PRIMARY KEY NOT NULL CHECK (length(ride_id) = 36 AND ride_id = lower(ride_id)),
    credential_scope TEXT NOT NULL CHECK (length(credential_scope) BETWEEN 1 AND 512),
    owner_account_uuid TEXT NOT NULL CHECK (length(owner_account_uuid) = 36 AND owner_account_uuid = lower(owner_account_uuid)),
    state TEXT NOT NULL CHECK (state IN ('recording', 'stopped')),
    started_at INTEGER NOT NULL CHECK (typeof(started_at) = 'integer' AND started_at > 0),
    stopped_at INTEGER CHECK (stopped_at IS NULL OR (typeof(stopped_at) = 'integer' AND stopped_at >= started_at)),
    stop_reason TEXT CHECK (stop_reason IN ('user', 'point_limit', 'duration_limit', 'permission_lost', 'location_unavailable', 'storage_failure', 'process_interrupted', 'session_changed', 'clock_changed')),
    updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer' AND updated_at >= started_at),
    title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 200),
    frozen_payload TEXT CHECK (frozen_payload IS NULL OR (typeof(frozen_payload) = 'text' AND length(CAST(frozen_payload AS BLOB)) BETWEEN 1 AND 524288 AND state = 'stopped')),
    revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0),
    CHECK (
        (state = 'recording' AND stopped_at IS NULL AND stop_reason IS NULL)
        OR
        (state = 'stopped' AND stopped_at IS NOT NULL AND stop_reason IS NOT NULL AND stopped_at <= updated_at)
    )
);
-- statement
CREATE TABLE ride_points_v2 (
    ride_id TEXT NOT NULL REFERENCES ride_drafts_v2 (ride_id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL CHECK (typeof(sequence) = 'integer' AND sequence BETWEEN 0 AND 4999),
    latitude REAL NOT NULL CHECK (typeof(latitude) IN ('real', 'integer') AND latitude BETWEEN -90 AND 90),
    longitude REAL NOT NULL CHECK (typeof(longitude) IN ('real', 'integer') AND longitude BETWEEN -180 AND 180),
    accuracy REAL NOT NULL CHECK (typeof(accuracy) IN ('real', 'integer') AND accuracy BETWEEN 0 AND 50),
    recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer' AND recorded_at > 0),
    PRIMARY KEY (ride_id, sequence),
    UNIQUE (ride_id, recorded_at)
);
-- statement
INSERT INTO ride_drafts_v2 (ride_id, credential_scope, owner_account_uuid, state, started_at, stopped_at, stop_reason, updated_at, title, frozen_payload, revision)
SELECT ride_id, credential_scope, owner_account_uuid, state, started_at, stopped_at, stop_reason, updated_at, title, frozen_payload, revision FROM ride_drafts;
-- statement
INSERT INTO ride_points_v2 (ride_id, sequence, latitude, longitude, accuracy, recorded_at)
SELECT ride_id, sequence, latitude, longitude, accuracy, recorded_at FROM ride_points;
-- statement
DROP TABLE ride_points;
-- statement
DROP TABLE ride_drafts;
-- statement
ALTER TABLE ride_drafts_v2 RENAME TO ride_drafts;
-- statement
ALTER TABLE ride_points_v2 RENAME TO ride_points;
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
