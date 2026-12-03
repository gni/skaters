# Multiplatform Development Roadmap

## Phase 1 - Architecture

- [x] Select Capacitor for mobile and Tauri for desktop.
- [x] Establish dedicated multiplatform directory.
- [x] Define architecture and security objectives.
- [x] Audit existing frontend browser-specific dependencies.
- [x] Review authentication, API transport and session lifecycle.
- [x] Review existing GPS recording, validation and draft persistence.
- [x] Define platform interfaces and supported capabilities.
- [x] Select Capacitor 8 and Tauri 2 and declare provisional native dependencies.
- [ ] Resolve exact dependency versions, review compatibility and commit lockfiles.

## Phase 2 - Shared platform integration

- [x] Introduce platform-neutral interfaces in shared frontend infrastructure.
- [x] Implement browser platform adapters.
- [ ] Accept browser feature parity and regression behavior.
  - [x] Foreground geolocation adapter and migration of all existing GPS consumers.
  - [x] Static TypeScript and import-boundary validation of GPS migration.
  - [x] Networking and lifecycle adapters; existing browser IndexedDB recovery retained.
- [x] Centralize platform capability detection.
- [x] Separate native recording from live location broadcasting.
- [x] Implement lifecycle handling and responsive layout changes.
- [x] Replace synchronous browser confirmation dialogs with shared accessible application dialogs.
- [x] Implement localized external-link failure feedback and guardian clipboard fallback.
- [ ] Accept dialog focus restoration, Android Back, keyboard interaction and clipboard behavior on supported devices.
- [x] Implement shared map container resizing, compact tablet navigation, keyboard-aware dialogs and touch-control adaptations.
- [ ] Accept browser and native layouts on supported screen sizes.

Acceptance: browser features remain functional without native frameworks or mandatory platform plugins.

## Phase 3 - Native authentication and networking

- [x] Review and specify native session protocol.
- [x] Implement secure credential lifecycle and restricted network bridge source.
- [x] Implement restricted REST transport source.
- [x] Implement native live-location WebSocket transport and restricted command integration source.
- [ ] Accept native live-location security, foreground lifecycle, revocation and compatibility before activation.
- [x] Implement session binding, account isolation and native connection cancellation source.
- [ ] Accept MFA, revocation, session replacement and account isolation.
- [x] Implement connection recovery, polling leases and bounded native control requests.
- [x] Enforce strict session verification responses and serialize frontend credential-invalidating operations.
- [x] Implement authenticated workspace recovery following uncertain credential transitions.
- [ ] Accept offline operation and reconnect behavior.

Acceptance: native authentication does not weaken existing browser or backend security controls and does not require unnecessary password prompts.

## Phase 4 - Android

- [ ] Initialize Capacitor Android project.
- [x] Implement native location permissions and recording lifecycle source.
- [x] Implement durable SQLite recording storage source.
- [x] Implement interrupted ride recovery source.
- [x] Implement idempotent ride synchronization source.
- [x] Implement phone and tablet layout changes.
- [ ] Compile the integrated Android application and accept recording with screen locked.

Acceptance: supported Android devices record private rides with the screen locked, recover interruptions and synchronize without duplicates. Verify permission denial and battery behavior.

## Phase 5 - iOS and iPadOS

- [ ] Initialize Capacitor Apple projects.
- [x] Implement Core Location recording and background behavior source.
- [x] Implement secure storage and durable ride persistence source.
- [x] Implement responsive layout and safe-area adaptations.
- [ ] Compile the integrated iOS application and accept orientation, tablet multitasking and background behavior.

Acceptance: supported Apple devices meet equivalent privacy, recording and recovery requirements within operating-system restrictions.

## Phase 6 - Desktop

- [x] Prepare Tauri application source, configuration and restricted command registration.
- [ ] Resolve dependencies and compile the integrated desktop application.
- [x] Define restricted capabilities and native commands.
- [x] Implement secure credentials and platform lifecycle source.
- [x] Implement desktop navigation, window configuration and shared keyboard controls.
- [x] Handle unavailable device geolocation explicitly.
- [x] Implement manual skatepark departure selection and route previews on devices without GPS.
- [x] Extend manual departure selection to all platforms without requiring GPS permission.
- [x] Integrate direct address-based departure selection.
- [x] Implement GPS-independent authorized meetup directions.
- [x] Implement location capability guidance and cancellable check-in acquisition.
- [x] Implement foreground navigation suspension on native application inactivity.
- [ ] Accept manual departure selection, address search and keyboard map interaction.
- [ ] Compile and accept desktop applications and session recovery on all three operating systems.
- [x] Prepare Windows, macOS and Linux packaging specifications.
- [ ] Confirm release architectures, minimum operating-system versions and distribution formats.

Acceptance: desktop applications support ordinary Skaters features without assuming mobile GPS capabilities or requiring a remote frontend runtime.

## Phase 7 - Offline functionality

- [x] Implement durable account-scoped native ride drafts and explicit idempotent upload retries.
- [x] Implement multiple durable native ride drafts, bounded inventory, explicit selection and synchronization.
- [x] Implement transactional version-1 to version-2 recording migration source.
- [ ] Accept migration rollback, queue capacity, account isolation and multiple pending rides on native devices.
- [x] Specify downloadable regional map packages and native trust boundaries.
- [x] Implement map integrity checks, versioning, storage quotas and installation manager source.
- [x] Implement restricted native bridges and localized offline-map management source.
- [x] Implement standalone local-only regional map viewer source.
- [x] Implement optional one-shot local positioning and explicit position clearing within downloaded regions.
- [x] Implement optional public skatepark datasets, restricted native retrieval and offline name search source.
- [x] Implement lightweight recording state, conditional draft retrieval and local stop-only recovery source.
- [x] Implement bounded native offline recording startup authorization and localized eligibility controls.
- [ ] Accept offline startup, authorization expiry, credential transitions and revocation behavior on native devices.
- [x] Review existing recording notifications and offline routing limitations.
- [x] Implement offline routing guidance and previously calculated route previews.
- [x] Define optional interruption notification scope, consent and privacy requirements.
- [x] Define future offline routing capability and independently versioned routing dataset requirements.
- [ ] Evaluate optional notification implementation after explicit approval.
- [ ] Select and accept a future offline routing engine before implementation.
- [x] Implement operator-side dataset verification and package preparation source.
- [ ] Accept prepared package compatibility, offline park searches and accessibility on supported devices.
- [x] Implement explicit network-cost consent and native download restrictions.
- [ ] Accept network-cost protection and permission behavior on supported devices.
- [x] Implement independent self-hosted regional package delivery service source.
- [ ] Connect and accept regional package distribution.
- [ ] Accept native compilation, installation recovery and offline rendering on supported devices.
- [x] Implement explicit downloaded basemap selection across ordinary map screens without online tile fallback.
- [x] Implement selected package availability checks, regional viewport adjustment and offline catalog action restrictions.
- [ ] Accept basemap switching, missing coverage, package replacement and map control accessibility.

Acceptance: active native rides continue recording during supported connectivity interruptions; unsynchronized data survives supported interruptions; retries do not duplicate saved rides. Online startup requires server verification. Explicit offline startup requires recent native authorization and an unexpired access credential in an already authenticated workspace. Offline cold startup is not supported. Native acceptance remains pending.

## Phase 8 - Release acceptance

- [ ] Review native dependencies and permissions.
- [ ] Complete device and operating-system compatibility matrix.
- [ ] Perform manual security and privacy acceptance.
- [ ] Perform accessibility and battery acceptance.
- [ ] Prepare signed release and update procedures.
- [x] Document current known limitations and non-destructive recovery procedures.
- [ ] Reconcile documented limitations with actual device acceptance results before release.

## Working constraints

Do not introduce mandatory cloud dependencies or duplicate the existing application. Do not install frameworks, generate native projects or perform deployment operations during the specification phase. Runtime tests, device testing, signing and distribution are performed separately by the project maintainer.

Each phase must distinguish implemented functionality, static verification and actual device acceptance. Do not mark runtime requirements complete based only on source inspection.
