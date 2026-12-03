# Native Session Lifecycle

## State model

- Signed out: no usable native credentials.
- Restoring: securely stored refresh credentials are being validated.
- Authenticated: native credentials and current account binding are established.
- Refreshing: one serialized refresh operation owns credential replacement.
- Unavailable: connectivity or secure-storage failure prevents session validation.
- Revoking: logout or account transition is in progress.

## Session transitions

Login and registration must follow the actual backend response contract. Establishing a new session must invalidate the previous frontend generation and prevent previous responses from replacing new credentials.

The native bridge must independently enforce session binding for authenticated operations. The backend remains authoritative for session identity and authorization.

Refresh must serialize across native commands and windows. A successful refresh must replace credentials without changing account ownership. An ambiguous refresh failure must not trigger an automatic refresh replay.

Explicit invalid-session responses must invalidate the affected credentials. Ordinary network errors must not be interpreted as confirmed server revocation.

Logout must stop broadcasting, stop or safely checkpoint private recordings, revoke the server session when reachable and remove locally stored credentials. Offline logout must distinguish local sign-out from confirmed server revocation. Never claim successful remote revocation without confirmation.

## Persistent storage

Use one securely stored session record per approved backend origin and application installation. Include the expiry and account ownership metadata required for recovery. Never persist passwords.

Write rotated credentials before exposing a successful refresh response. A secure-storage failure must invalidate unsafe credential state and produce an explicit recovery error. No plaintext fallback.

## Response handling

Accept new authentication cookies only on reviewed credential-establishing or refresh operations. Accept credential deletion only on reviewed session-invalidating operations. Unexpected authentication cookie changes must fail safely.

The desktop Rust implementation includes validated in-memory cookie handling, operating-system-backed refresh credential persistence, serialized session coordination and restricted authenticated HTTP integration. Android and Apple implementations follow the equivalent native session contract. Access credentials remain in native memory. Native compilation and runtime acceptance are pending.
