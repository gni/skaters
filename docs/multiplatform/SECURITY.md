# Multiplatform Security and Privacy Policy

## 1. Infrastructure independence

Skaters must not require proprietary cloud services for core functionality. Authentication, maps, routing, storage, live communication and synchronization remain under project control.

Do not introduce Firebase, Supabase Cloud, Ionic Appflow, hosted analytics, commercial tracking SDKs or external authentication providers as mandatory dependencies.

Operating-system distribution, signing, notarization and optional notification services are documented exceptions. Remote push notifications are excluded from the initial release. Any future remote push integration requires an explicit architectural decision and privacy review. Local recording indicators and Android's required ongoing recording notification remain independent of remote push infrastructure.

## 2. Secure but low-friction authentication

Maintain long-lived revocable user sessions with controlled credential renewal. Do not request passwords repeatedly for ordinary social activities.

Normal authenticated sessions are sufficient for eligible friendship management, location access grants, location access renewal and ordinary application activities.

Preserve stronger authentication for guardian confirmation, password changes and sensitive administration. Administrator MFA must never be bypassed by native authentication.

Reauthentication must not automatically repeat sensitive actions or restore revoked permissions.

## 3. Credential protection

Use operating-system-backed secure storage where available: Android Keystore-backed mechanisms, Apple Keychain and suitable desktop credential stores.

Do not store passwords, refresh credentials or other authentication secrets in localStorage, sessionStorage, IndexedDB, ordinary SQLite tables, logs or plaintext configuration files.

If secure credential storage is unavailable, fail safely or require a new login. Never silently fall back to plaintext storage.

Native sessions must be revocable. Logout, password changes, account deactivation and account transitions must retain existing security guarantees across platforms.

## 4. Native bridge isolation

Bundle application assets locally. Reject untrusted WebView navigation and open validated external links in the system browser.

Enforce a restrictive content security policy appropriate to each platform. Do not expose arbitrary shell execution, unrestricted filesystem access, arbitrary native HTTP requests or general-purpose native secret access to the frontend.

Tauri capabilities and mobile plugin permissions must follow least privilege. Validate all native bridge inputs. Restrict backend communication to approved destinations and prevent credential forwarding to unrelated origins.

Do not enable cleartext networking or disable TLS certificate validation in release builds. First-party production transport requires TLS 1.3 and hybrid X25519MLKEM768 key exchange at ingress. Native device compatibility must be established before release. See the [post-quantum security policy](../POST_QUANTUM_SECURITY.md) for enforcement boundaries and acceptance requirements.

## 5. Location privacy

Request location permissions when the user initiates a relevant feature, not at application startup.

Private ride recording does not imply consent to share location. Display active recording and broadcasting states clearly. Provide immediate stop controls.

Preserve backend eligibility checks, one-hour sharing expiration, session validation and automatic access revocation following friendship removal or blocking.

Younger accounts must retain all existing location and guardian safety restrictions. Native capabilities must not provide alternative ways around backend policy.

Location samples must not appear in diagnostic logs, analytics or crash reports.

## 6. Local data protection

Store ride data in private application storage. Partition records by account identity. Define explicit retention, deletion and recovery behavior for unsynchronized data.

Review OS backup behavior so sensitive local data and credentials are not unintentionally copied to external cloud backups. Consider database encryption based on the platform threat model. Do not claim that SQLite alone provides encryption.

Prevent cross-account data exposure, duplicate synchronization and stale credentials after logout.

## 7. Dependencies and releases

Prefer maintained open-source dependencies with minimal permissions and a clear license. Review native plugin source, transitive dependencies and network behavior before adoption.

Use lockfiles and dependency vulnerability checks. Keep release builds reproducible where practical.

Sign application packages and verify update signatures. Desktop updates may use a self-hosted update service. Mobile updates must respect operating-system and distribution-channel requirements.

No unsigned remote executable code or silent remote WebView bundle replacement.

## 8. Security acceptance

Verify authentication isolation, session expiry, revocation, unauthorized native commands, navigation restrictions, offline recovery, account switching, permission denial and location-sharing behavior on supported devices before release.

Static checks alone do not establish native runtime security. Document unresolved threats and platform limitations before distribution.
