# Multiplatform implementation handover

## Readiness

Core multiplatform functionality is implemented in source. The existing React application remains canonical. Frontend TypeScript, import-boundary and tracked patch-formatting checks have passed. Static Python syntax validation, seven native configuration syntax checks and formatting inspection of 181 untracked source files have also passed. Native compilation, dependency resolution, device acceptance and distribution have not been performed. This is not a release-ready application.

## Platform support

| Feature | Web | Android | iOS/iPadOS | Windows/macOS/Linux |
|---|---|---|---|---|
| Shared responsive interface | Existing | Source ready | Source ready | Source ready |
| Authentication and REST | Existing | Native source | Native source | Native source |
| Foreground GPS | Browser | Native source | Native source | Unavailable |
| Private background recording | Not provided | Native source | Native source | Unavailable |
| Live location | Browser | Foreground source | Foreground source | Receive-only source |
| Downloadable regional maps | Not provided | Native source | Native source | Native source |

Native features remain subject to activation and acceptance.

## Source locations

- frontend/src/shared/platform: platform contracts and browser/native adapters.
- frontend/src/app: common bootstrap, routing, layouts and external-link failure feedback.
- frontend/src/shared/ui/ConfirmationDialog.tsx: shared accessible confirmation interface, including native Back handling through PlatformDialog.
- frontend/src/features/rides: private recording and draft synchronization.
- frontend/src/features/location: session-bound live location.
- frontend/src/shared/map: shared online and downloaded basemaps.
- frontend/src/pages/OfflineMapsPage.tsx: regional map management.
- multiplatform/mobile: Capacitor configuration, runtime and native integration sources.
- multiplatform/desktop: Tauri runtime, capabilities and Rust implementation.
- multiplatform/shared/recording/schema-v1.sql and migrate-v1-v2.sql: shared native recording schema and transactional queue migration.
- backend/app/integrations/offline_map_catalog.py and offline_map_service.py: optional independent regional package distribution.

## Maintainer acceptance sequence

1. Review the working tree and include all intended new implementation files in version control. Ordinary git diff does not include untracked files.
2. Select a permanent application identifier and trusted production backend origin. Review framework dependencies and lock exact versions.
3. Prepare native assets and integrate Android and Apple host projects according to PACKAGING.md. Keep native features disabled.
4. Compile the native targets and resolve platform-specific API compatibility issues.
5. Accept application startup, navigation, responsive layouts, keyboard behavior, authentication, MFA, credential recovery and account isolation on every target.
6. Accept private recording on mobile, including locked-screen operation, interruption recovery, permission denial, expired sessions and duplicate-safe synchronization.
7. Accept foreground live location, session invalidation, grant revocation, permission interruptions, socket cancellation, queue limits and polling leases. Confirm desktop remains receive-only.
8. Prepare reviewed regional map packages and connect the independent distribution service. Accept downloads, metered-network restrictions, corruption recovery, local rendering and package replacement.
9. Review accessibility, battery use, operating-system compatibility, signing and secure update procedures.
10. Enable individual native capabilities only after the relevant acceptance requirements pass.

## Activation restrictions

Android: com.skaters.nativebridge.RECORDING_ENABLED, com.skaters.nativebridge.OFFLINE_MAPS_ENABLED and com.skaters.nativebridge.LIVE_LOCATION_ENABLED remain false.

Apple: SkatersRecordingEnabled, SkatersOfflineMapsEnabled and SkatersLiveLocationEnabled remain absent or false.

Desktop: SKATERS_NATIVE_OFFLINE_MAPS and SKATERS_NATIVE_LIVE_LOCATION remain unset.

Backend live-location authorization, exact trusted origins and account restrictions remain mandatory. Never expose native credentials through JavaScript or weaken navigation and transport policies to bypass integration problems.

## Known limitations and acceptance risks

- Destructive actions and internal navigation confirmations use shared application dialogs. Browser beforeunload protection remains for unsaved ride recordings. Native focus restoration, Android Back behavior and clipboard compatibility require acceptance. Guardian invitation codes remain manually selectable when automatic copying is unavailable.

- Native dependencies and operating-system APIs have not been compiled or accepted. In particular, verify Android plugin foreground initialization, Apple WebSocket handshake response availability and iPadOS multi-scene lifecycle behavior.
- Android WebSocket message-size validation occurs after complete message receipt. Review allocation and compression behavior before activation.
- The 15-second native polling lease and five-second frontend control deadline require device acceptance; operating-system scheduling can affect timing.
- Live sharing stops locally on native disconnection or inactivity. Stopping updates does not itself revoke an existing viewer grant.
- Desktop receives authorized shared locations but has no GPS broadcasting or recording capability. Manual skatepark directions support a selected map center or departure address without requiring GPS. Authorized meetup directions support manual map-center departures. Check-ins require measured device location and connectivity.
- Native foreground navigation stops on application inactivity and requires an explicit restart. Private meetup routes are invalidated when connectivity is reported offline.
- Previously started native rides can continue offline. Explicit offline recording startup requires a recent native verification lease, an unexpired access credential and an already authenticated workspace. Upload still requires server confirmation. Offline cold startup is unsupported.
- Native storage supports one active recording per installation, up to 10 pending drafts per account and an installation-wide insertion quota of 100 drafts. No automatic eviction is performed.
- Downloaded basemap selection is document-scoped and resets on application reload. Selected packages are checked when the map opens. Missing packages or coverage never cause implicit online tile fallback. Explicit selection of a region outside the current view centers the map within its coverage.
- Offline basemaps are not a global network-disable mode. Search, routing, skatepark discovery and live sharing can require connectivity.
- Downloaded maps support packaged skatepark search and optional one-shot local positioning on supported devices. New route calculation and address geocoding require connectivity. Previously calculated public skatepark routes may remain available within the current workspace. Private meetup route previews require continued authorization.
- Regional packages have not been provisioned and their delivery service is not connected to the public reverse proxy.
- Registry recovery preserves potentially recoverable files; automatic restoration or downgrade is not provided.

## Recovery procedures

- Startup failure: completely close and reopen the application. Do not clear application storage or credentials as a first recovery step.
- Session verification failure: reconnect if necessary and retry verification. Ambiguous credential-changing operations require reverification and must never be automatically replayed. Retained private drafts must remain isolated under their original account identity.
- Unknown recording state: use the recording status retry or explicit stop-only recovery control. A failed status request does not prove that GPS recording stopped.
- Unconfirmed synchronization: retry the existing frozen upload rather than creating a replacement ride. Preserve the client-generated ride identifier.
- Recording storage failure: preserve the database and associated recovery files. Do not automatically recreate, downgrade or delete the database.
- Queue capacity reached: review, synchronize or explicitly discard existing drafts. Never silently evict pending recordings.
- Offline map rendering failure: retry local tiles and check the installed package version. Do not silently substitute online maps.
- Unavailable secure credential storage: restore access to the operating-system credential store. Never switch to plaintext credential persistence.

## Related specifications

ARCHITECTURE.md, AUTHENTICATION.md, SECURITY.md, COMPATIBILITY.md, RECORDING.md, LIVE_LOCATION.md, OFFLINE_MAPS.md, PACKAGING.md and ROADMAP.md remain the detailed specifications. Completion of source implementation does not establish runtime acceptance.
