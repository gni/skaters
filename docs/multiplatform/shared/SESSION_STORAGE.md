# Native Session Storage Requirements

## Server contract

Secure deployments use the configured access-cookie name with a __Host- prefix. The default production cookie names are __Host-skater_access_token and __Host-skater_access_token_refresh. Deployments may configure a different base name.

Native configuration must explicitly identify the approved HTTPS origin and production cookie names. Do not silently accept insecure development cookie names.

## Credential handling

- Accept authentication cookies only from the approved HTTPS backend.
- Require Secure, HttpOnly, host-only scope and Path=/ for production authentication cookies.
- Respect expiry, Max-Age and explicit deletion.
- Never expose authentication cookies through JavaScript responses.
- Persist refresh credentials only in an operating-system-backed credential store.
- Keep access credentials exclusively in native memory.
- Serialize credential rotation and account transitions.
- Treat a failed secure-storage write as a session integrity failure, not permission to store credentials in plaintext.
- Do not retry an ambiguous refresh or mutation automatically.
- Preserve the existing server-side seven-day session expiration and revocation behavior.

## Platform targets

Android: Keystore-backed credential encryption.
Apple platforms: Keychain.
Windows: OS-backed credential protection.
Linux: suitable Secret Service credential storage where available.

If a secure persistent store is unavailable, persistent login must be unavailable. No plaintext fallback.

## Current limitations

The desktop source now contains restricted authenticated HTTP transport, cookie validation, session state management and an OS credential-store adapter. Access credentials remain in memory. Refresh-only records have a versioned format and explicit expiration validation.

The credential-store adapter uses Apple Keychain, Windows Credential Manager or Linux Secret Service through explicitly selected keyring features. No plaintext fallback is implemented. OS credential synchronization, backup and roaming behavior must be reviewed before release; OS-backed storage alone does not establish that credentials never leave the device.

The native session coordinator must serialize all credential-store operations and perform blocking credential-store calls outside the asynchronous UI executor. Prevent concurrent application processes from sharing and rotating the same credential record.

Before dispatching a refresh, session replacement or session-invalidating operation, invalidate the old persistent credential record. Persist a valid replacement before reporting success. This prevents crash recovery from automatically replaying a possibly consumed refresh credential. Storage failures must be surfaced explicitly.

Restoration requires backend validation before exposing account data. WebView reloads require a trusted lifecycle mechanism to reset frontend session binding without permitting stale requests from another account.

The credential store and refresh-record restoration are connected to the native session coordinator and restricted command handlers in source. Native WebSocket integration also exists. Native compilation, dependency auditing, secure-storage behavior, credential rotation and connection lifecycle acceptance remain pending.
