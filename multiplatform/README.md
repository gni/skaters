# Skaters Multiplatform

Native applications for Android, iOS, iPadOS, Windows, macOS and Linux, built around the existing Skaters web application.

## Objectives

- Maintain one shared React and TypeScript application.
- Reuse the existing FastAPI backend and domain modules.
- Provide reliable native GPS recording and offline ride recovery.
- Preserve user privacy without unnecessary authentication prompts.
- Operate without mandatory proprietary cloud services.
- Keep native integrations replaceable and independently maintainable.
- Preserve the existing browser application as a first-class platform.

## Technology decisions

| Target | Technology |
| --- | --- |
| Android phones and tablets | Capacitor, Kotlin where native integration is required |
| iPhone and iPad | Capacitor, Swift where native integration is required |
| Windows | Tauri and Rust |
| macOS | Tauri and Rust |
| Linux | Tauri and Rust |
| Browser | Existing React and TypeScript application |
| Native persistence | SQLite and operating-system credential storage |
| Browser persistence | IndexedDB |
| Backend | Existing FastAPI application |
| Maps | Existing map interface and self-hosted geographical services |

## Directory responsibilities

- mobile/: Capacitor configuration and Android/iOS native projects.
- desktop/: Tauri configuration and desktop native integrations.
- shared/: Platform-neutral native bridge specifications and shared packaging contracts.
- ../docs/multiplatform/: Architecture, security policies and implementation roadmap.
- ../frontend/: Canonical application source and design system.
- ../backend/: Canonical server-side business logic and authorization.

Native packages consume compiled frontend assets. They must not maintain independent copies of application screens or business logic.

## Specifications

- [Architecture](../docs/multiplatform/ARCHITECTURE.md)
- [Security](../docs/multiplatform/SECURITY.md)
- [Roadmap](../docs/multiplatform/ROADMAP.md)
- [Compatibility](../docs/multiplatform/COMPATIBILITY.md)
- [Authentication](../docs/multiplatform/AUTHENTICATION.md)
- [Recording](../docs/multiplatform/RECORDING.md)
- [Packaging](../docs/multiplatform/PACKAGING.md)
- [Live location](../docs/multiplatform/LIVE_LOCATION.md)
- [Offline maps](../docs/multiplatform/OFFLINE_MAPS.md)
- [Handover](../docs/multiplatform/HANDOVER.md)
- [Client versions](../docs/multiplatform/CLIENT_VERSIONS.md)
- [Native public links](../docs/multiplatform/mobile/NATIVE_PUBLIC_LINKS.md)
- [Shared platform contracts](../docs/multiplatform/shared/)

## Current status

The multiplatform source implementation now includes restricted native networking, secure credential storage, session recovery, mobile background recording, multiple durable ride drafts, offline regional maps, native live location, manual route departures and responsive phone, tablet and desktop layouts.

The shared frontend has passed TypeScript and import-boundary checks. Native dependency resolution, compilation, host-project integration and device acceptance remain pending. Optional native capabilities are disabled by default.

See [HANDOVER.md](../docs/multiplatform/HANDOVER.md) for current limitations and acceptance requirements.

Installation, signing, distribution and runtime acceptance are separate implementation and operational tasks.
