# Native Networking Bridge

## Contract

The canonical TypeScript bridge contract lives in frontend/src/shared/platform/native/contracts.ts. The frontend adapter converts native responses into standard Response objects for compatibility with the existing API client.

## Native responsibilities

- Configure one approved HTTPS backend origin independently of untrusted JavaScript input.
- Validate request paths against an explicit API route and method allowlist.
- Reject absolute URLs, ambiguous encodings, path traversal and unexpected destinations.
- Reject redirects rather than forwarding credentials to redirected destinations.
- Enforce TLS certificate validation and bounded request and response sizes.
- Maintain a private native cookie store, with persistent credentials protected by OS-backed secure storage.
- Never return Cookie, Set-Cookie or authorization credentials to JavaScript.
- Preserve the existing Skaters session-binding and share-revision headers.
- Supply the configured trusted service origin where required by the existing server protocol. This origin is not evidence of native application identity.
- Serialize login, logout, refresh and credential replacement operations.
- Reject stale account generations and prevent responses from an earlier account from replacing current credentials.
- Process credential rotation and cookie deletion atomically where possible. Fail safely when persistence fails.
- Never automatically replay ambiguous state-changing requests.
- Enforce bounded timeouts and cancellation. Cancellation does not establish that a server mutation was rolled back.
- Avoid logging request bodies, cookies, credentials and private location information.

## WebSocket integration

The existing location service requires the session cookie, an approved origin and the matching session-binding subprotocol. Native WebSocket implementations must supply these through the private credential store without exposing cookies to JavaScript.

Native broadcasting remains disabled until authentication, connection lifecycle and authorization behavior are implemented and verified.

## Platform implementations

Android: restricted native networking implementation exposed through a dedicated Capacitor plugin.

iOS: restricted native networking implementation using platform networking and secure credential storage.

Desktop: restricted Tauri Rust commands with a private HTTP client and OS-backed credential storage.

Do not enable generic Capacitor HTTP interception or unrestricted Tauri HTTP plugins as substitutes for this bridge.

## Status

The shared frontend transport adapter, restricted native command handlers, secure credential storage, API route allowlists, WebSocket handling and runtime integration have source implementations for Android, iOS/iPadOS and desktop targets. Desktop live location is receive-only. Native dependency resolution, compilation, integration and platform acceptance remain pending. Native packages must not be released before these requirements are satisfied.
