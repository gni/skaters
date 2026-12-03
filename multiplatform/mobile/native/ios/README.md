# iOS and iPadOS native implementation

Preparatory Swift sources for the restricted SkatersNative Capacitor plugin. This is not a generated Xcode project.

## Source implementation

- RequestPolicy.swift: default-deny API authorization matching the Android and desktop policies.
- KeychainCredentialStore.swift: device-only, non-synchronizing Keychain storage with explicit credential invalidation and write verification.

The persistent store is intended for refresh-only session records. Access credentials remain in native memory. Keychain accessibility is AfterFirstUnlockThisDeviceOnly to permit completion of dispatched credential transactions after the screen locks. No background session refresh or repeated biometric prompt is introduced.

- SessionCookies.swift and SessionState.swift: native cookie validation, session binding and credential transitions.
- NativeRequest.swift: trusted bundle configuration and restricted request validation.
- RestrictedHTTPTransport.swift and ResponseHeaders.swift: bounded HTTPS exchanges and response-header handling.
- NativeHTTPClient.swift and SessionCoordinator.swift: authenticated API requests and serialized credential persistence.
- NativeMapClient.swift: independent anonymous map networking.
- ExternalLinks.swift: approved system-browser destinations.
- NativeServices.swift and SkatersNativePlugin.swift: native startup and bounded Capacitor workers.

## Native ride recording

- RideSQLite.swift and RideDatabase.swift: protected, backup-excluded SQLite storage, transactional recording and recovery.
- RideDataCipher.swift: independent AES-256-GCM recording key in device-only, non-synchronizing Keychain storage; authenticated coordinates, accuracy, ride titles and frozen upload bodies. Schema v3 migrates existing recordings transactionally. Metadata such as timestamps, owner identifiers and recording counts is not field-encrypted. Missing encryption keys prevent opening v3 storage; never recreate a key to bypass recovery.
- RideDraft.swift, RideTrackValidation.swift and RideUpload.swift: account ownership, GPS validation and immutable synchronization payloads.
- RideRecorder.swift: recording state, monotonic clock validation and interruption handling.
- RideLocationTicket.swift and RideLocationDriver.swift: cancellable startup and explicit Core Location collection.
- RecordingRuntime.swift: bounded GPS worker, native recording ownership and session-transition protection.
- SkatersNativePlugin.swift: binding-scoped status, start, stop, upload and confirmed discard commands.

Recording remains disabled unless the trusted SkatersRecordingEnabled boolean in Info.plist is explicitly enabled. Leave it disabled during integration.

The generated native project must link SQLite3, Security and CryptoKit, package all four canonical recording SQL resources (schema-v1.sql, migrate-v1-v2.sql, migrate-v2-v3-prepare.sql and migrate-v2-v3-finish.sql) under skaters/recording/, supply localized NSLocationWhenInUseUsageDescription strings and configure UIBackgroundModes with the location value. Do not request Always authorization solely for this feature.

Actual device acceptance must verify precise-location permission changes, screen locking, interruption recovery, background indicators, SQLite sidecar protection, energy consumption and stopping from the application UI. Acknowledged location-manager startup does not guarantee an accurate GPS fix or uninterrupted background execution.

## Privacy manifest

Include `PrivacyInfo.xcprivacy` in the generated application target. See [PRIVACY_MANIFEST.md](../../../../docs/multiplatform/mobile/ios/PRIVACY_MANIFEST.md) for the first-party required-reason API audit, dependency review and operator-owned collection disclosures. The checked-in source manifest does not establish archive inclusion or store acceptance.

## Remaining integration and acceptance work

- Trusted HTTPS configuration from the native application bundle.
- Verify cookie-header normalization against actual server responses.
- Verify URLSession request-recovery behavior; exactly-once mutation delivery is not guaranteed.
- Verify exclusive host attachment and plugin deallocation during native controller replacement. The process retains its native services, credentials and active recording across exclusive host handoff. A replacement host must establish a fresh session binding. Overlapping hosts are rejected.
- Prohibit shared credential access from app extensions.
- Verify native map rendering and response limits on devices.
- Register the Capacitor plugin, restrict WebView navigation and verify lifecycle behavior.
- Keychain reinstall behavior and storage recovery review.
- Foreground GPS privacy descriptions and permission acceptance.

No third-party cloud service or plaintext credential fallback is required. Native compilation and actual device acceptance remain mandatory before release.
