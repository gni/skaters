# Native Packaging

Status: platform source implementations and native host integration sources are prepared. Native project integration, compilation and device acceptance are pending. Not ready for distribution.

## Frameworks

- Mobile: Capacitor 8 for Android, iOS and iPadOS.
- Desktop: Tauri 2 for Windows, macOS and Linux.
- Frontend: the existing React application remains canonical.

Framework dependency ranges are provisional. Resolve and review exact versions and commit dependency lockfiles before release development.

The application identifier com.example.skaters is a placeholder. Replace it with a permanent project-owned identifier before generating native mobile projects or publishing applications.

## Asset isolation

Each native package expects a generated web-assets directory. These directories must not contain separately maintained application code and are excluded from Git.

Do not copy the existing browser production bundle directly into these directories. Native assets require an explicit platform-aware build configuration, authenticated native transport, approved backend destinations and self-hosted map configuration.

Platform-specific asset preparation is defined by frontend/vite.mobile.config.ts and frontend/vite.desktop.config.ts. Native bundles use dedicated entry points and restricted platform adapters. Desktop distribution remains disabled pending release acceptance.

## Native host integration

Android: include the Kotlin sources under mobile/native/android/src/main/java in the generated application module. The generated main Activity should inherit from SkatersBridgeActivity, which registers SkatersNativePlugin. Merge the preparatory recording service and permission declarations into the application manifest without replacing generated application settings.

iOS and iPadOS: include mobile/native/ios/Sources/SkatersNative in the application target and select SkatersBridgeViewController as the bridge controller in Main.storyboard. Link the system SQLite3 library. Preserve generated Capacitor lifecycle handling.

Both mobile platforms must package all four canonical resources from shared/recording/ (schema-v1.sql, migrate-v1-v2.sql, migrate-v2-v3-prepare.sql and migrate-v2-v3-finish.sql) under the trusted native resource directory skaters/recording/. All four resources are required for new installations and encrypted migration from earlier database versions. Do not copy them into publicly served WebView assets or maintain independent platform copies.

Native configuration must supply the trusted backend origin and production cookie name. Recording activation must remain false until actual native acceptance. Android uses com.skaters.nativebridge.RECORDING_ENABLED metadata; iOS uses the SkatersRecordingEnabled Info.plist boolean.

Native live location is independently disabled by default. Android uses com.skaters.nativebridge.LIVE_LOCATION_ENABLED metadata and iOS uses the SkatersLiveLocationEnabled Info.plist Boolean. Keep both false until secure handshake, permission-prompt interruptions, session replacement, foreground lifecycle, revocation and connection cancellation have passed native acceptance. The trusted backend HTTPS origin must already be approved by the server's WebSocket origin policy. Do not add a wildcard origin or expose native cookies to JavaScript. Live sharing is foreground-only and must not automatically resume after a connection closes or the app becomes inactive.

The native document-navigation policy expects https://localhost on Android and capacitor://localhost on iOS, with memory-based application routing. Do not enable remote server URLs or broad navigation exceptions. Verify the policy against the resolved Capacitor version before release.

## Release security

- No remote development server in production.
- No cleartext networking or mixed content.
- No unrestricted native HTTP or cookie bridge.
- No arbitrary shell or filesystem access.
- No mandatory proprietary cloud services.
- Restrict navigation and native bridge access to trusted application assets.
- Require signed distribution packages and verified updates.
- Review dependency versions, permissions, CSP and OS compatibility before release.

## Desktop distribution specification

Desktop distribution remains disabled. The following are proposed release targets, subject to dependency resolution and acceptance on each supported operating system.

### Windows

- Target x64 initially; assess ARM64 as a separate compatibility target.
- Provide a signed installer with predictable installation, upgrade and removal behavior.
- Verify the supported WebView runtime and document prerequisite handling without silently downloading unapproved software.
- Use the existing Windows-native credential store. Never replace unavailable credential storage with plaintext persistence.
- Preserve user-owned offline packages during supported upgrades. Document uninstall retention and removal behavior explicitly.

### macOS

- Target Apple Silicon and Intel separately until universal packaging has been accepted.
- Provide a signed and notarized application distributed through an approved installation channel.
- Preserve the application identifier, signing identity and Keychain access across supported upgrades.
- Review sandboxing, entitlements and application-support storage before distribution.
- Verify window restoration, keyboard interaction, sleep and resume behavior.

### Linux

- Target x86_64 initially, with ARM64 evaluated separately.
- Evaluate AppImage and distribution-specific packages against the supported desktop environments and system libraries.
- Require a functioning Secret Service credential store for persistent authentication. Handle missing or locked stores without insecure fallback.
- Verify both Wayland and X11 environments within the declared support matrix.
- Document package integrity verification, permissions, desktop integration and uninstall behavior.

### Shared release requirements

- Record exact minimum operating-system versions and supported architectures after dependency resolution and manual acceptance.
- Keep native assets, application version and backend compatibility metadata aligned.
- Preserve account isolation, credential scope and local database compatibility during upgrades.
- Publish checksums and signed release metadata through project-controlled infrastructure.
- Initially support explicit signed updates rather than introducing an automatic updater. Self-managed releases must pass `frontend/tools/stage-signed-release.mjs` on a trusted Linux/macOS operator host with a pinned ML-DSA-65 public key, independently established minimum release sequence and private persistent state directory. Install the exact staged artifact using the approved platform installer and platform signature verification. Preserve trusted sequence state across upgrades and recovery. No automatic updater or remote WebView replacement is introduced; native platform verification and installation acceptance remain required.
- Never enable remote WebView bundle replacement or general-purpose native shell access.

## Platform prerequisites

Android requires a supported Android SDK, JDK and development environment. iOS and iPadOS require macOS and Xcode. Desktop targets require their supported Rust and operating-system toolchains.

Framework installation, native project generation, compilation, signing and device acceptance are performed separately by the maintainer.
