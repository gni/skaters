# Android native security implementation

This directory contains preparatory Kotlin sources for the restricted SkatersNative Capacitor plugin. It is not a generated Android application or a standalone Gradle project.

## Implemented source

- RequestPolicy.kt: default-deny API route and session policy.
- SessionCookies.kt: secure cookie validation and refresh-only restoration.
- AndroidCredentialStore.kt: Android Keystore AES-GCM encryption with app-private, no-backup persistent records.

- NativeRequest.kt: trusted HTTPS configuration and request validation.
- SessionState.kt: session binding and credential transitions.
- NativeHttpClient.kt: restricted OkHttp transport and bounded responses.
- SessionCoordinator.kt: serialized credential persistence and HTTP processing.
- ProcessOwnership.kt: exclusive application process ownership.
- NativeMapClient.kt: anonymous and bounded map requests.
- NativeServices.kt: trusted manifest configuration and process-owned initialization.
- SkatersNativePlugin.kt: restricted Capacitor methods and bounded background workers.
- ExternalLinks.kt: approved external destinations.

## Native recording source

- RideDatabase.kt: account-scoped SQLite recording repository and interrupted-draft recovery.
- RideDataCipher.kt: independent Android Keystore AES-256-GCM key, encrypted GPS coordinates, accuracy, ride titles and frozen upload bodies, and transactional schema-v3 migration. Timestamps, owner identifiers and recording counts remain database metadata. A missing encryption key prevents opening existing v3 storage; there is no plaintext fallback.
- Package all four canonical recording resources (schema-v1.sql, migrate-v1-v2.sql, migrate-v2-v3-prepare.sql and migrate-v2-v3-finish.sql) under the trusted native assets directory skaters/recording/.
- RideDraft.kt and RideTrackValidation.kt: recording models and GPS acceptance rules.
- RideRecorder.kt: native recording state and interruption handling.
- RecordingRuntime.kt: process-owned recording subsystem and session-transition protection.
- RideRecordingService.kt: private location foreground service with an explicit Stop notification action.
- src/main/AndroidManifest.xml: preparatory service and permission declarations.

The Capacitor plugin defines binding-scoped recordingStatus, recordingStart, recordingStop, recordingUpload and recordingDiscard operations. RecordingLaunch.kt checks foreground Activity state and existing permissions, then waits for native GPS service startup acknowledgement on the background worker. RideUpload.kt verifies authenticated persistence before acknowledging deletion of the frozen local payload. The mobile UI includes explicit location and notification permission handling and localized recording status. All recording commands remain disabled by the trusted RECORDING_ENABLED manifest metadata, which defaults to false. Native compilation, storage protection review, notification resources and actual device acceptance remain mandatory before activation.

No unrestricted background location permission, boot receiver, automatic recording restart or automatic location upload is introduced. Saving a ride to the account is an explicit user action. Screen-lock operation requires actual device acceptance.

## Native dependency

The HTTP implementation targets the OkHttp 5 API (`com.squareup.okhttp3:okhttp`). Select an exact reviewed version compatible with the generated Capacitor Android project and commit its dependency locks. No HTTP logging interceptor or generic cookie jar may be added.

## Required before activation

- Trusted canonical HTTPS configuration supplied by native host code.
- Exclusive process ownership for the credential scope.
- Restricted HTTP transport with redirects and automatic retries disabled.
- Serialized session coordinator with pre-dispatch persistent credential invalidation.
- Independent anonymous map transport.
- Capacitor plugin registration and trusted WebView lifecycle handling.
- Startup verification and sanitized errors across the bridge.

The credential store requires API level 26 or higher for atomic file replacement. Encryption keys are OS-managed; hardware-backed protection is device-dependent. Storage failures must stop credential-changing operations. No plaintext fallback is permitted.

The process owns a single native service container. Replacement Capacitor hosts may attach only after the previous host's session executor terminates. Reattachment preserves native credentials and active recording state but requires a fresh authenticated WebView session bootstrap. Overlapping hosts are rejected; failed secure-storage initialization still requires process recovery.

The package namespace com.skaters.nativebridge is provisional and independent of the final application identifier. All source requires compilation, security review and device acceptance before release.
