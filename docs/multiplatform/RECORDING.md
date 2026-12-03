# Native Ride Recording and Persistence

## Existing browser implementation

The browser recorder uses geolocation observations, timestamp and accuracy validation, plausible movement checks, IndexedDB recovery and client-generated ride identifiers. Recovery drafts expire after 24 hours. Tracks currently contain at most 5000 points. Web Locks provide exclusive workspace ownership where supported.

## Native requirements

- Native mobile recording must continue during supported screen-lock and background conditions without relying on WebView timers.
- The native recorder owns its lifecycle independently of React screens.
- SQLite transactions persist samples and recording state durably.
- Only one active private recording is permitted per application installation.
- Recording ownership must be associated with the authenticated account and its immutable identity where available.
- Account transitions must stop recording and prevent cross-account access.
- Reopening the application must recover interrupted recording state without silently starting another recording.
- Preserve existing server track-size, duration, coordinate and payload constraints.
- Use client ride identifiers for idempotent synchronization.
- Delete local unsynchronized data only after confirmed server persistence or explicit user discard.
- Native permission denial, storage exhaustion and recording interruptions must be visible to the user.
- Private recording must never enable live location broadcasting.

## Platform behavior

Android: native location service, explicit recording notification and durable sample persistence.

iOS and iPadOS: Core Location integration with supported background behavior and explicit recording state.

Desktop: the current implementation does not provide foreground GPS or private recording. Saved ride history remains available.

Browser: preserve existing foreground recording and recovery behavior. Do not promise screen-locked recording.

## Recording visibility and recovery

Authenticated screens outside the ride workspace provide an account-bound recording indicator and a direct return to the recorder. Its native state request exposes a Boolean only, without GPS coordinates or draft metadata. Polling is suspended while the application is hidden.

Session verification failures provide an explicit local stop-only recovery action. The existing native session binding and retained recording ownership must still match. This action never grants access to private drafts or permits upload, discard or recording startup. If authorization or native execution fails, the interface reports uncertainty and directs users to available operating-system recording controls.

Recording status failures do not imply that recording has stopped. Foreground local status recovery uses reduced-frequency polling after failures. Online startup and uploading require server verification. Explicit offline startup is supported in source within an already authenticated workspace, subject to a matching unexpired access credential and a native in-memory authorization issued within the preceding five minutes. Local stopping does not require network access when native ownership checks succeed. Upload retries remain explicit.

The native recorder supports conditional snapshot retrieval using the last validated draft identifier and revision. Native storage compares both values inside its existing account-scoped transaction before loading GPS points. Unchanged drafts return a minimal acknowledgement. The frontend retains only the current workspace snapshot in memory and invalidates it after uncertain reads, recording mutations, session changes and workspace teardown. Polling timers are suspended while the application is hidden. Explicit recovery requests obtain a complete snapshot. The recorder also retrieves a bounded inventory of up to ten local drafts, reuses validated paths for unchanged revisions and retrieves individual changed drafts by exact account-scoped identifier. Offline startup eligibility is advisory and independently rechecked by native code.

## Notification policy

The initial release relies on Android's ongoing recording notification, Apple's background location indicator and the shared in-app recording status. No remote push provider is required. Android recording requires notification permission and an enabled recording channel. Loss of notification availability during recording triggers the existing native interruption and draft recovery workflow. Actual notification visibility and interruption timing remain subject to operating-system behavior and device acceptance.

Optional interruption notifications are deferred until explicit consent and platform acceptance requirements have been agreed. Future notifications should use generic localized content, omit coordinates, route details, account identifiers and private ride titles, and open the authenticated recording recovery screen rather than exposing draft data directly.

Notifications must never restart recording, enable live sharing, initiate synchronization or override session authorization. Avoid duplicate alerts and automatic permission prompts at application startup.

## Privacy and independence

Use local application storage, no third-party tracking SDK, no external telemetry and no mandatory cloud synchronization. Review operating-system backup exclusions and local data encryption requirements.

## Acceptance

Actual device verification is required for screen-lock recording, recovery, permission changes, account transitions, battery consumption and synchronization. Static validation alone is insufficient.
