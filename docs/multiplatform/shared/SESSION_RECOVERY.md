# Session Recovery

The desktop session coordinator owns credentials and processes requests serially through a bounded queue. Credential-store operations execute outside the asynchronous networking executor.

## Rotation safety

Before a credential-changing request is dispatched, the old persistent refresh record is removed. Successful replacement credentials are persisted before the response is returned to the frontend.

If the application terminates during this exchange, recovery may require signing in again. This is preferable to automatically replaying a potentially consumed refresh token.

Ordinary network failures do not remove an established session. Ambiguous refresh failures invalidate local credentials. A failed password change with a definitive client-error response may retain the existing session.

## Storage failure

A secure-storage failure blocks the session coordinator and clears its in-memory credentials. Cleanup is attempted, but persistent deletion must not be reported as successful when the operating system cannot confirm it. Recovery must explicitly address the storage failure before restoring a session.

## Cancellation

Queued requests with abandoned callers are skipped. Dispatched requests complete credential processing even when the caller stops waiting. Cancellation is not proof that a server-side mutation was rolled back.

An ambiguous logout or password-change failure invalidates the displayed authenticated workspace and requires session verification before account data becomes accessible again. HTTP 400 and 422 validation errors and HTTP 429 rate-limit responses retain their ordinary error handling. Authorization failures, conflicts and other uncertain responses require session recovery. Reconnection may trigger session verification, but never replay the original credential mutation. Never automatically replay the failed mutation or represent an uncertain logout as confirmed server revocation.

## Integration status

Source implementations exist for exclusive application-instance ownership, trusted backend-origin configuration, WebView session-generation synchronization, restricted IPC, native WebSocket authentication and cancellation, and user-facing recovery controls.

Remaining acceptance requirements:

- Verify native compilation and resolved dependency compatibility.
- Verify secure-storage availability, credential rotation and interrupted session recovery on each supported operating system.
- Verify cancellation and session replacement during concurrent requests.
- Verify window and application lifecycle behavior, including suspended native connections.
- Verify localized recovery controls and account isolation.

Source implementation does not establish runtime acceptance. Keep optional native capabilities disabled until their acceptance requirements pass.
