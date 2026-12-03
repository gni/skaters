# Native Authentication and Networking

Status: native authentication and restricted networking implemented in source; native compilation and security acceptance pending.

## Existing guarantees

The server uses signed access credentials, rotating refresh credentials, revocable seven-day sessions, immutable account identity validation, session binding, browser origin checks and CSRF protection. Administrator MFA and sensitive-action reauthentication remain enforced by the server.

## Preferred approach

Evaluate reusing the existing session protocol with an isolated native cookie store and a restricted native networking bridge. Native code owns credential storage, cookie processing, session renewal and authenticated transport. The shared frontend receives application responses, not raw authentication credentials.

The native transport must restrict requests to explicitly approved backend HTTPS destinations and supported API routes. It must not expose arbitrary HTTP requests or allow the frontend to override security-sensitive headers. Where required by the existing protocol, the native transport may supply the configured trusted service origin; the backend browser-origin policy must not be weakened. Origin headers are not proof of native application identity.

If the existing cookie protocol cannot be reused securely across supported platforms, specify a separate native session contract before implementation. Do not silently relax browser CSRF protection or accept unbound credentials.

## Requirements

- Keep browser authentication and same-origin restrictions intact.
- Store persistent authentication credentials using OS-backed secure storage.
- Serialize refresh operations and account transitions.
- Preserve refresh replay detection and server-side session revocation.
- Prevent automatic replay of ambiguous state-changing requests.
- Restrict WebSocket connections to the configured Skaters service.
- Reject untrusted redirects and prevent credential forwarding to unrelated destinations.
- Preserve MFA and sensitive-action authorization.
- Never require repeated password confirmation for ordinary location access.
- Never log credentials, authentication payloads or private location data.
- Do not use proprietary cloud authentication providers.

## Offline behavior

A temporary network outage must not be treated as a confirmed logout. Locally recorded private rides remain recoverable under their original account identity. Offline operation does not authorize new server-side sharing actions. Revalidate account ownership before synchronization.

### Bounded private recording startup (source implementation, acceptance pending)

Use a native-only, in-memory recording startup authorization with a provisional maximum age of five minutes, measured using a monotonic clock. Issue it only following successful server verification of the currently bound account. An unexpired access credential, matching session binding and matching verified immutable account identity remain mandatory.

Invalidate authorization on credential transitions, logout, account replacement, authentication rejection, binding reset, secure storage failure and process termination. Only an HTTP 200 authenticated bootstrap or HTTP 204 session verification can renew the lease. Other HTTP responses from those verification operations invalidate the previous lease. Ordinary transport interruptions do not extend the lease. A failed authentication request must never trigger automatic offline authorization.

Local startup must remain an explicit recording action, independently subject to foreground lifecycle, GPS permissions, recording ownership and storage capacity. It must not authorize upload, sharing, credential renewal, account bootstrap or general offline authentication. Existing stop-only recovery remains separate.

Remote revocation cannot be detected during a network outage. The short authorization window limits that exposure but does not eliminate it. Recording activation remains disabled pending security and device acceptance.

## Acceptance

Verify session renewal, replay handling, logout, account switching, revoked sessions, TLS validation, destination restrictions and WebSocket authentication on each supported platform. Static source checks are insufficient to establish native transport security.
