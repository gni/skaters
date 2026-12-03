# Native live location

## Supported behavior

- Web: existing secure same-origin browser WebSocket.
- Android and iOS/iPadOS: foreground receive and explicit broadcast support.
- Windows, macOS and Linux: receive-only transport. No GPS broadcasting command.
- Private ride recording remains independent and must never implicitly publish location.

## Authorization

Use the existing /location/ws endpoint with skaters.location.v1 and the verified session-binding subprotocol. Native transports use the trusted configured backend origin, normal certificate validation and access-only cookies held in native memory. Never expose refresh credentials or arbitrary socket destinations through IPC. The backend remains responsible for youth-account restrictions, viewer authorization, grant expiry, revocation, session validity and coordinate rounding. Preserve the existing exact origin allowlist.

## Connection lifecycle

One connection per native host or desktop document. Authentication is serialized with native credential operations. Logout, credential refresh, account replacement and host reattachment invalidate previous connections. Mobile sockets close when the application becomes inactive. Desktop foreground activity uses document visibility and window focus: losing focus suspends reception and clears displayed locations through the shared connection lifecycle. Returning to the foreground requires a fresh authorized connection. Desktop commands remain fenced by document generation. Native window minimization, suspension and focus behavior require platform acceptance. Every native connection has a 15-second polling lease, checked independently of JavaScript. Only successful native polling renews an established lease; sending coordinates does not. Expired connections are cancelled and their queued location messages and broadcasting authorization are discarded.

The bridge accepts open, poll and close. Mobile additionally accepts explicit setBroadcasting and sendPosition operations. Each command is scoped to a connection identifier. Native broadcasting consent is never persisted or transferred to a replacement connection. Backgrounding, disconnection and explicit stop invalidate broadcasting intent.

## Resource limits

- 1024-byte incoming location messages and a queue of at most 32 messages.
- Overflow closes the connection rather than silently dropping removal notifications.
- One frontend polling request at a time, nominally every second, with a five-second response deadline. Broadcasting authorization and position-send commands also have a five-second response deadline.
- Native mobile sends are throttled and rounded to three decimal places. No offline queue or retry of position messages.
- All native transports have a 15-second polling lease. Desktop additionally limits both frame and assembled message sizes and has a 90-second inactivity limit.
- Android message validation occurs after complete message receipt; review allocation behavior before enabling.

## Activation

All native capabilities default to disabled:

- Android metadata: com.skaters.nativebridge.LIVE_LOCATION_ENABLED (Boolean).
- iOS Info.plist: SkatersLiveLocationEnabled (Boolean).
- Desktop build environment: SKATERS_NATIVE_LIVE_LOCATION=1 (unset by default).

The frontend also requires the backend live_location capability. Native commands enforce their own activation flags. Do not enable until native compilation and device acceptance are complete.

## Acceptance still required

Verify TLS, subprotocol negotiation, access-only cookie delivery, rejection of redirects and unexpected credential updates, session replacement, cancelled authentication, foreground transitions, iPadOS scene behavior, GPS permission prompts, viewer expiry, revocation, reconnect behavior, stalled IPC, queue overflow, idle connections and native host destruction. Verify desktop never sends application location data. Exercise focus loss, minimization, window restoration, operating-system sleep and resume, including interruptions during connection establishment. Confirm localized controls and screen-reader status announcements. Verify ordinary browser live location remains compatible.

The UI reports connection state and local broadcasting intent, not confirmation that another person received a location. Stopping updates does not revoke a viewer's existing grant; use the explicit revocation control for that purpose.
