# Existing Application Compatibility Audit

## Reusable components

- React and TypeScript application features.
- Existing responsive design system and localization.
- Generated OpenAPI contracts and backend domain authorization.
- Leaflet map rendering.
- Existing ride validation and client-generated ride identifiers.

## Platform integration requirements

| Existing dependency | Required adaptation |
| --- | --- |
| navigator.geolocation | Foreground location adapter and separate native ride recorder |
| IndexedDB | Account-scoped native durable storage |
| navigator.locks | Native concurrency and recording ownership |
| Browser WebSocket | Restricted authenticated native transport |
| Relative API URLs | Explicit native backend destination |
| Cookie authentication | Dedicated native session integration review |
| Browser history | Native navigation and deep link integration |
| pagehide and visibilitychange | Native lifecycle integration |
| beforeunload | Native recording lifecycle protection |
| localStorage preferences | Retain only for non-sensitive preferences |
| Public map service defaults | Explicit self-hosted destinations for native releases |

## Initial implementation strategy

Introduce shared platform interfaces incrementally. Preserve browser behavior and validate each migration before integrating native frameworks.

Foreground location and background ride recording are distinct interfaces. A browser geolocation watch must not be presented as reliable native background recording.

The current API client deliberately enforces same-origin requests. Native networking must preserve equivalent destination restrictions, session isolation and authorization without weakening the browser implementation.

Native authentication, secure credential storage, durable mobile recording, explicit idempotent ride synchronization, restricted live location and regional offline maps have source implementations. Native compilation, dependency compatibility, operating-system behavior and device acceptance remain pending. Release packaging also remains pending.

Offline functionality does not grant offline authentication. An existing native recording can continue locally when connectivity is interrupted, subject to operating-system permissions and lifecycle restrictions. Online recording startup and synchronization require server verification. Explicit offline recording startup is supported in source within an already authenticated workspace, subject to recent native authorization and an unexpired access credential. Offline cold startup is not supported. Downloaded public map and skatepark data can be accessed independently of authenticated account data through the standalone viewer. Downloaded maps do not calculate routes offline.

## Platform capability differences

- Desktop users can calculate skatepark routes from a manually selected departure point or address without GPS permission.
- Authorized meetup routes also support manual map-center departure selection without GPS access, while retaining existing friendship and pin-expiry checks. Private meetup route previews are invalidated when the connectivity hint reports offline.
- Native foreground GPS navigation stops when the application becomes inactive and requires an explicit restart. Private background ride recording remains independent.
- Manual departure coordinates are never treated as measured device locations or used for check-ins or live broadcasting.
- Check-in controls explicitly indicate unavailable positioning or connectivity. Delayed positioning callbacks are rejected when their originating account workspace has been invalidated.
- Desktop ride history remains available even though new GPS recordings are unsupported.
- Downloaded regional maps support optional one-shot positioning on devices with location services.
- Desktop live-location reception is suspended when the application loses foreground focus. OS-specific behavior remains subject to acceptance.
- Native recording drafts support explicit revision-bound discard confirmation and duplicate-safe synchronization.
