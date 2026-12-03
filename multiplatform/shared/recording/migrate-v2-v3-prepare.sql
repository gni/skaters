CREATE TABLE ride_drafts_v3 (
    ride_id TEXT PRIMARY KEY NOT NULL CHECK (length(ride_id) = 36 AND ride_id = lower(ride_id)),
    credential_scope TEXT NOT NULL CHECK (length(credential_scope) BETWEEN 1 AND 512),
    owner_account_uuid TEXT NOT NULL CHECK (length(owner_account_uuid) = 36 AND owner_account_uuid = lower(owner_account_uuid)),
    state TEXT NOT NULL CHECK (state IN ('recording', 'stopped')),
    started_at INTEGER NOT NULL CHECK (typeof(started_at) = 'integer' AND started_at > 0),
    stopped_at INTEGER CHECK (stopped_at IS NULL OR (typeof(stopped_at) = 'integer' AND stopped_at >= started_at)),
    stop_reason TEXT CHECK (stop_reason IN ('user', 'point_limit', 'duration_limit', 'permission_lost', 'location_unavailable', 'storage_failure', 'process_interrupted', 'session_changed', 'clock_changed')),
    updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer' AND updated_at >= started_at),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 40 AND 2048),
    frozen_payload TEXT CHECK (frozen_payload IS NULL OR (typeof(frozen_payload) = 'text' AND length(CAST(frozen_payload AS BLOB)) BETWEEN 40 AND 700000 AND state = 'stopped')),
    revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0),
    CHECK (
        (state = 'recording' AND stopped_at IS NULL AND stop_reason IS NULL)
        OR
        (state = 'stopped' AND stopped_at IS NOT NULL AND stop_reason IS NOT NULL AND stopped_at <= updated_at)
    )
);
-- statement
CREATE TABLE ride_points_v3 (
    ride_id TEXT NOT NULL REFERENCES ride_drafts_v3 (ride_id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL CHECK (typeof(sequence) = 'integer' AND sequence BETWEEN 0 AND 4999),
    encrypted_point TEXT NOT NULL CHECK (length(encrypted_point) BETWEEN 40 AND 256),
    recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer' AND recorded_at > 0),
    PRIMARY KEY (ride_id, sequence),
    UNIQUE (ride_id, recorded_at)
);
