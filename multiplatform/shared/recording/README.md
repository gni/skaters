# Native ride recording storage

See [Ride track validation contract](../../../docs/multiplatform/shared/recording/TRACK_VALIDATION.md) for shared movement rules, backend upload constraints and native sample-filtering requirements.

The shared schema-v1.sql defines the initial Android and iOS SQLite database. Native migration adapters must execute its six statements inside one transaction, using the explicit statement boundary comments. Enable foreign keys before migration and set user_version only after every statement succeeds. Reject unknown versions and unrecognized existing databases.

## Version 2 migration (source implementation, acceptance pending)

The migrate-v1-v2.sql resource introduces support for multiple unsynchronized drafts while preserving the original recording identifiers, account ownership, GPS points, revisions and frozen upload payloads.

The native migration loader must execute all fourteen statements inside a single transaction with foreign keys enabled. Verify draft and point counts before and after the migration, verify foreign-key integrity, and update user_version only after successful validation. Any failure must roll back without deleting or resetting the existing database.

Version 2 retains one active recording per installation. New drafts are limited to ten per account and credential scope and one hundred per installation. Existing drafts above the installation quota are preserved. No automatic eviction is permitted.

Both native migration loaders now target version 3, with version 2 as an intermediate migration. Account-scoped inventory retrieval, exact draft selection and the queue-aware frontend have source implementations. Native compilation, migration rollback, preservation of existing data and device acceptance remain mandatory before recording activation.

## Ownership

Require the authenticated immutable account UUID, obtained from a trusted native server response. Validate canonical UUID syntax in native code. A user identifier supplied by JavaScript is not authorization. Scope every draft operation to the verified account and configured backend credential scope.

Allow one active recording per installation and up to ten drafts per account and credential scope, subject to the installation-wide insertion quota. Stop active recording before any account transition. Never expose another account's draft.

## Persistence and recovery

Use private, backup-excluded storage. Review platform file protection, encryption and SQLite sidecar handling before release. App-private storage alone is not a guarantee of application-level encryption.

Append each accepted GPS point and update its parent revision in the same transaction. Commit before publishing progress. Enforce server duration, track size, coordinate, payload and movement plausibility limits in the native recorder.

Recover interrupted recordings as stopped at the last committed sample, or their start time if empty. Never silently resume. Do not automatically delete native unsynchronized drafts using the browser's 24-hour recovery policy.

## Upload

Use the immutable ride UUID as clientRideId. Freeze the upload payload before dispatch and preserve it across ambiguous retries. Delete a stopped draft only after confirmed server persistence or explicit authenticated-owner discard. Do not upload or refresh authentication credentials independently from the background recorder.

## Integration

Package all four canonical resources, schema-v1.sql, migrate-v1-v2.sql, migrate-v2-v3-prepare.sql and migrate-v2-v3-finish.sql, under the trusted native resource directory skaters/recording/ on Android and iOS. Version 3 replaces coordinate, accuracy, title and frozen-payload plaintext with authenticated AES-256-GCM envelopes. Native code performs the encrypted copy between the preparation and finalization statements in the same transaction. The schema alone does not encrypt data. Secure deletion is enabled, but historical plaintext copies, flash wear-leveling, and old backups are not guaranteed erased. Validate key loss, migration rollback, screen-lock operation and maximum-size recordings on real devices before enabling recording. Do not maintain manually divergent schema copies. No database or filesystem interface may be exposed to JavaScript.

Android and Apple recording repositories implement transactional initialization, interrupted-ride recovery, account-scoped retrieval, atomic sample persistence, explicit stopping, frozen upload payloads, upload acknowledgement and confirmed discard. Native recording lifecycle and restricted JavaScript bridge integrations exist in source. Track validation mirrors frontend movement plausibility calculations; backend validation remains authoritative. Native compilation, migration acceptance and device behavior remain unverified. Recording activation flags must remain disabled until acceptance.
