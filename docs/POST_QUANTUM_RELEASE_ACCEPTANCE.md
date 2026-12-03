# Remaining post-quantum release acceptance

The third-phase source changes add application-layer mobile recording encryption, opt-in private map TLS, offline trust-domain replacement and stateful signed release staging. They do not constitute a completed production rollout.

## Native recordings

Android uses a dedicated AES-256-GCM Android Keystore key; iOS uses CryptoKit AES-256-GCM and a dedicated AfterFirstUnlockThisDeviceOnly Keychain item. Schema v3 replaces coordinates, accuracy, ride titles and frozen upload bodies with authenticated ciphertext. Point authentication binds ride UUID, sequence and recorded timestamp. Existing recording metadata (including owner, time, state and count) remains in SQLite; this is field encryption, not whole-file encryption or whole-database integrity protection. No claim is made that it prevents an attacker with arbitrary database-write or live process access from changing metadata. The existing OS file protections and account predicates remain necessary.

The v1/v2 to v3 migration runs inside the existing database transaction and checks row counts and foreign keys. A missing key on an existing v3 installation is a recovery failure, not a reason to reset storage. Package all four canonical SQL assets and keep recording flags off until generated Android and Apple projects compile and pass device acceptance. Verify frozen-payload byte identity, owner isolation, interruption recovery, oversized historical inventory handling, tampered ciphertext, missing keys, transaction rollback, background screen lock, upload retry and account deletion. Secure deletion is best effort, not guaranteed removal from old snapshots or flash media.

## Private maps

Apply `docker/docker-compose.maps.yml` followed by `docker/docker-compose.internal-maps.yml` in addition to the complete private deployment stack. The preflight accepts `--maps` with or without `--console`. Issue the maps trust domain with `maps-routing`, `maps-tiles`, `maps-geocoder`, `maps-routing-client` and `maps-frontend` roles. Only clients should receive their client identities. The externally provisioned map engines must expose the expected DNS names and strict mTLS ports. Reference gateway configurations are in `docker/backend/maps-service-gateway.conf` and `docker/backend/maps-routing-gateway.conf`. For each gateway, share an isolated network namespace with exactly its map engine, configure the engine to listen only on loopback port 18080, and mount the appropriate leaf identity at `/run/skaters-map-server`. No host-published plaintext port or separate network path to the engine is permitted. These are configuration templates, not deployed services. Verify actual engine binding support, nginx configuration, DNS, requests, timeouts, rate limits, privacy logging and certificate/handshake rejection in staging. External maps or SMTP remain subject to external provider security.

## Certificate compromise and rotation

Run `bash docker/backend/rotate-private-trust.sh DOMAIN NEW_DIRECTORY` on the offline CA host to prepare a replacement root and all role identities for a trust domain. Supported domains: public-api, console-api, database, redis and maps. No existing keys or live mounts are changed. This implements domain-wide replacement as the revocation mechanism: isolate the compromised service, stop all consumers in the affected domain, provision every replacement role with appropriate UID/GID and permissions, remove the old trust anchors, recreate affected services, verify that new credentials succeed and old credentials fail. Keep the CA key offline. Do not retain an old compromised CA in a trust bundle. No online CRL/OCSP or zero-downtime rotation automation exists. Coordinate this with backup and recovery plans and never overwrite data-encryption keys during certificate rotation.

## Explicit self-managed release staging

The repository intentionally has no native updater and desktop bundling remains disabled. Do not add a generic executable-download bridge. Instead, before an approved manual installation, run on a trusted Linux/macOS release operator host:

```sh
node frontend/tools/stage-signed-release.mjs /trusted/release.pub skaters-linux.tar.gz skaters-linux.manifest.json linux-x86_64 1 /trusted/private-release-state
```

The state directory must already exist, be operator-owned and private (0700), under an independently protected parent. The key must be pinned through an independent trust channel. Supply the actual trusted release floor, not necessarily 1. The tool copies the artifact into a private directory, verifies ML-DSA-65 and the SHA-512 artifact digest, and durably advances the per-target acceptance floor before publishing the verified staging path. Concurrent operations are refused; an interrupted lock requires explicit operator recovery. Identical accepted releases may be retried; conflicting artifacts with the same sequence are rejected. Install only the exact staged artifact, after platform signature validation. The floor tracks accepted releases, not successful installations. Protect state against rollback, loss, same-user tampering and unauthorized restoration. This is not a hardware monotonic counter, not an installer and not integrated into App Store or Play Store distribution. Do not execute arbitrary downloaded packages as part of this verification tool.

## Build and deployment gates

Console bundle budget remains 170000 gzip bytes, with the console-only reviewed English/French message subset and browser map tile rendering. The actual console production build measured 167700 total JS bytes; public production build and import-boundary checks also passed. SQLite accepted the canonical v1/v2/v3 schema transition on the implementation host. These checks do not substitute for native encryption and production TLS acceptance.

Before enabling private overlays, complete ML-DSA certificate issuance, encrypted-volume provisioning, PostgreSQL 18 migration, Redis TLS, Nginx/Uvicorn live verification, actual Psycopg and Redis client handshake validation, backup restoration and server ride encryption migration. Verify normal and negative handshakes at each hop. Native projects and target toolchains were not available during this implementation. Public browser certificate authentication remains limited by public PKI interoperability. No production service was deployed or production data migrated.
