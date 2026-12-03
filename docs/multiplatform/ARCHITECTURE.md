# Multiplatform Architecture

Status: shared platform integration and native source implementations are established. Native dependency resolution, compilation, integration and platform acceptance remain pending.

## 1. Architectural principles

The existing frontend remains the canonical application. Capacitor and Tauri are native hosting and integration layers, not independent business applications. The FastAPI backend remains authoritative for account identity, authorization, friendships, guardian relationships, ride validation and live location permissions.

Preserve existing modular boundaries and generated API contracts. Platform integration must not introduce direct cross-feature implementation dependencies or duplicate domain logic.

## 2. Platform abstraction

Introduce a platform-neutral integration layer within the frontend shared infrastructure. Business features consume interfaces rather than importing Capacitor or Tauri directly.

Required interfaces:

- Platform capabilities: supported features, permissions and device limitations.
- Geolocation: current position, foreground observation, accuracy and permission state.
- Ride recorder: start, stop, recover, status and durable track retrieval.
- Secure storage: restricted credential lifecycle operations without arbitrary secret enumeration.
- Local persistence: account-scoped ride drafts and pending synchronization.
- Application lifecycle: foreground, background, suspension and resume events.
- Networking: authenticated requests, connection state and cancellation.
- External navigation: validated links opened in the operating-system browser.
- Notifications: mandatory platform recording indicators where required; additional local notifications require a separate consent and privacy review. Remote push is excluded from the initial release.
- Offline maps: optional regional downloads and storage management.

Unsupported capabilities must be represented explicitly. Do not silently substitute unreliable behavior or pretend desktop hardware provides accurate GPS.

## 3. Shared user interface

Phones use touch-friendly controls, safe-area layouts, bottom navigation and fullscreen maps. Tablets support portrait and landscape layouts with optional split panels. Desktop uses resizable windows, persistent navigation, keyboard shortcuts and accessible focus management.

Use the existing design system and localization. Device-specific presentation must not create separate business workflows.

## 4. Native ride recording

Native mobile recording must not depend on JavaScript continuing to execute inside a backgrounded WebView.

Android requires a native location recording service with appropriate permission handling and visible recording notification. iOS requires a native Core Location integration with supported background behavior and explicit user consent.

The native recorder owns the recording lifecycle and durable track storage. The frontend observes its state and renders progress. Opening or closing a screen must not restart or discard an active recording.

Recording states include idle, starting, recording, stopping, interrupted and completed. Transitions must be serialized and recoverable. An interrupted recording must be presented for recovery rather than silently resumed without consent.

Persist timestamps, coordinates, accuracy, account identity and client ride identifier. Reject malformed or implausible samples using a consistent validation policy. The backend remains authoritative for final validation.

Preserve current server track-size, duration and payload constraints. Any increase in supported limits requires coordinated backend and frontend contract changes.

Screen-lock support is an acceptance requirement for supported mobile platforms, not an unconditional guarantee after force termination, permission revocation or operating-system intervention.

## 5. Private recording and live sharing

Private ride recording and live location broadcasting are separate capabilities with separate state and user consent.

A ride must never activate broadcasting automatically. Background broadcasting is excluded from the initial native release. Preserve current friendship checks, youth-account restrictions, sharing revisions, one-hour access expiration and revocation behavior.

## 6. Offline persistence

Use native SQLite for durable mobile ride data and IndexedDB for browser drafts. Evaluate desktop persistence against the same interface.

Persist locally before attempting network synchronization. Use stable client-generated ride identifiers and existing server idempotency guarantees. A failed or ambiguous network response must not create duplicate rides or delete unsynchronized data.

Pending synchronization must be account-scoped, bounded and visible. Never synchronize one account's data using another account's credentials. Logout must stop recording and synchronization or present a clear recovery choice without exposing data to a subsequent account.

Offline map downloads are optional and separate from ride recording. Recording must remain usable without downloaded map tiles.

## 7. Authentication and networking

Keep the existing browser cookie, CSRF and session-binding architecture unchanged.

Native authentication requires a dedicated design and integration review because local WebView origins differ from the deployed web origin. Do not disable browser security controls to make native networking work.

Preferred design: a narrowly scoped native authentication and networking bridge, with credentials held by native code and requests restricted to the configured Skaters backend. If separate native session credentials are required, use revocable, expiring sessions with securely stored rotating refresh credentials and short-lived access credentials. Reuse backend domain authorization, rate limiting, MFA and session revocation rules.

The native session contract is documented in AUTHENTICATION.md and implemented in the restricted native session services. Native acceptance remains pending. Do not expose credentials to ordinary JavaScript storage or create a generic privileged HTTP proxy.

REST and WebSocket requests must use encrypted transport. Handle session expiry, reconnects, offline operation and account transitions explicitly.

## 8. Maps and external resources

Continue using the existing map provider abstraction. Native packages must support the configured self-hosted tile, geocoding and routing services without silently switching to public providers.

Map attribution remains visible on all platforms. Offline geographical datasets require appropriate licensing, versioning, integrity verification and storage quotas.

## 9. Native packaging

Mobile and desktop packages consume versioned production frontend assets. No dependency on a remote frontend development server in release builds.

Keep platform permissions minimal, native bridge commands narrowly defined and platform-specific dependencies isolated.

Framework versions, plugin choices, application identifiers, supported OS versions and packaging procedures require explicit review before initialization.
