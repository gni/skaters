# Private post-quantum deployment

**Status: opt-in source implementation, not a verified production deployment.** Do not activate these overlays until all acceptance checks pass in staging. Existing Compose deployments remain unchanged by these overlays. The public TLS policy from the first phase remains strict hybrid key exchange with the configured browser-trusted certificate.

## Requirements and scope

- Python 3.15 with OpenSSL 3.5+ and Uvicorn 0.47+ supporting `ssl_context_factory`. The implementation host has Python 3.14 and cannot execute the private TLS context. Verify the actual container dependencies and lockfile before release.
- Nginx with OpenSSL 3.5+ supporting ML-DSA TLS signatures and hybrid key exchange.
- PostgreSQL 18 with OpenSSL 3.5+ for `ssl_groups` and `ssl_tls13_ciphers`; a compatible Psycopg/libpq build with ML-DSA certificate support. The PostgreSQL 17 data directory must not be opened by PostgreSQL 18.
- Redis 8.12 or newer with OpenSSL 3.5+ and `tls-groups` support, including the matching Redis CLI. Select maintained, verified image digests, not arbitrary images. Redis clients use a dedicated Python TLS context, including for asynchronous location fanout.
- OpenSSL 3.5+ CLI, age 1.3+ for hybrid backup recipients, Node.js with ML-DSA-65 support for detached release signatures, and Linux LUKS2 for encrypted host storage.

Separate CA trust domains are used for public API ingress, private console ingress, PostgreSQL and Redis. Internal TLS requires TLS 1.3, X25519MLKEM768, ML-DSA-65 and authenticated certificates. API and Redis Python clients are configured directly; PostgreSQL clients require certificate and hostname validation and depend on the verified server for the hybrid-only group restriction. Do not equate server configuration with an observed live handshake.

## Provision private identities

Generate CAs on a trusted offline machine. Keep encrypted CA private keys offline, not in the repository or containers. Use a separate output directory for each CA and role. The following illustrates the public API domain:

```sh
bash docker/backend/internal-pki.sh init public-api /offline/public-api-ca
bash docker/backend/internal-pki.sh issue /offline/public-api-ca backend internal-pki/backend
bash docker/backend/internal-pki.sh issue /offline/public-api-ca frontend internal-pki/frontend
bash docker/backend/internal-pki.sh issue /offline/public-api-ca backend-probe internal-pki/backend-probe
```

Repeat with domain `console-api` and roles `console-backend`, `console-frontend`, `console-probe`; domain `database` and roles `db`, `db-runtime`, `db-migrate`; domain `redis` and roles `redis`, `redis-runtime`, `redis-probe`. Create parent directories securely before issuing. Transfer only the issued leaf identity files and CA public certificate over a protected channel. Never transfer CA signing keys to service hosts. Leaf certificates expire after 90 days. Issue replacements to a new directory, verify the key pair, trust chain and role, then replace the appropriate mounted files and recreate the affected services in a coordinated maintenance window. Restart all consumers on key changes; do not assume hot reload. Rotation is an operator procedure, not an unattended CA service. Immediate revocation/CRL automation is not implemented. If a leaf is compromised, isolate it and replace the affected trust domain if needed; do not wait for expiry.

Issued leaf directories initially have owner-only permissions. Set ownership to each actual container's service UID/GID, with directories 0700, private keys 0600 and public certificates 0644. The PostgreSQL server key must be readable by the actual postgres process and satisfy its ownership requirements. Probe certificates must be readable by the healthcheck process. Do not make private keys world-readable to solve a mount error. The API trusts only clients from its own dedicated CA; do not issue general-purpose client certificates under those CAs. Probe client keys also authorize TLS access and must be treated as sensitive.

## Data migration and host protection

1. Take a verified, independently encrypted backup and perform a restore rehearsal. For new PostgreSQL backups, the tracked backup script requires native `age1pq1` recipients. Generate with `age-keygen -pq -o /secure/offline-backup-key.txt`; save the derived recipient from `age-keygen -y` to a separate recipients file. Store identities offline. Existing classical backups remain decryptable using the old identity, but are not retroactively quantum-resistant. For PostgreSQL 18 restore rehearsals, explicitly set `SKATERS_BACKUP_RESTORE_IMAGE` to a verified compatible PostgreSQL 18 image; the original restore helper defaults to PostgreSQL 17 for existing deployments.
2. Provision separate LUKS2 data volumes with AES-XTS and 512 bits of combined key material (two AES-256 keys). Use a high-entropy volume unlock key and protected recovery material. Migrate the database to a new PostgreSQL 18 cluster using a rehearsed, supported upgrade or dump/restore procedure. Preserve migration ownership, role grants, constraints, application rows and retry keys; verify the result before changing any production mount. Copy Redis persistence only through a consistent stopped/snapshotted procedure. Never reinitialize an existing cluster or automatically format disks. The overlays deliberately require an existing PostgreSQL 18 directory.
3. Export `SKATERS_POSTGRES18_DATA` and `SKATERS_REDIS_ENCRYPTED_DATA` as canonical existing mount directories, plus `SKATERS_POSTGRES_PQ_IMAGE` and `SKATERS_REDIS_PQ_IMAGE` as verified image references. The read-only `check-encrypted-storage.sh` verifies a direct LUKS2 mapper; layouts using other mapping stacks need an equivalent independent verification. This verifies a mapping, not key entropy, encrypted swap or historical copies.
4. Provision an independent 32-byte random ride-data key encoded as 64 lowercase hexadecimal characters plus newline in `internal-pki/ride-data-key/key` with restricted ownership. Keep a separate protected recovery copy. This key is not a CA key, signing secret, Redis password or email key. Do not rotate or lose it without a separate coordinated re-encryption procedure; online ride-key rotation is not implemented.
5. Deploy all ride readers and writers from the new version together with `SKATERS_RIDE_ENCRYPTION=migrate` and the encrypted-rides overlays. Stop old writers first. Run `python -m app.reencrypt_ride_paths` in the configured backend container. This migrates bounded batches in place, authenticating ciphertext against the immutable ride owner UUID and row ID. It preserves the JSON column schema and external API. A failure stops the migration; completed batches remain valid and the command can be rerun. Set the mode to `required`, rerun the verification command, and restart all readers. In required mode plaintext rows are rejected rather than silently returned. Test save, retries, list, rename, delete, export and account deletion. Do not roll back to application code that cannot read the encrypted JSON representation.
6. Ride GPS history is encrypted at the application layer. Ride title, timestamps, distance and ownership metadata remain visible to the database. Existing WAL, free pages, backups and snapshots can still contain old plaintext; storage migration, backup retention and secure media retirement are separate tasks. Host encryption does not protect against a live privileged host compromise. Native Android/iOS ride storage now has AES-256-GCM field-encryption and v3 migration source implementations in addition to OS file protection. Native builds and device migration acceptance remain pending; see [remaining release acceptance](POST_QUANTUM_RELEASE_ACCEPTANCE.md). Optional map services, external mail, third-party services and public certificate authentication remain separate boundaries.

## Compose deployment

Keep the original production environment file. Use the following overlays together for a complete private public-API deployment candidate:

```sh
bash docker/backend/check-private-deployment.sh
```

The preflight checks encrypted volume mappings, certificate validity and key matching, required ride encryption mode and Compose syntax. It does not start services or establish cryptographic acceptance. Set `SKATERS_PRIVATE_ENV_FILE` if your production Compose environment file differs from `.env.compose.prod`. Add `--console` to the preflight when deploying the private console.

Run Docker Compose from the repository root with `--project-directory .`. Production Compose file order: `docker/docker-compose.yml`, `docker/docker-compose.internal-api.yml`, `docker/docker-compose.internal-database.yml`, `docker/docker-compose.internal-redis.yml`, `docker/docker-compose.encrypted-storage.yml`, `docker/docker-compose.encrypted-rides.yml`. For the console append `docker/docker-compose.console.yml`, `docker/docker-compose.internal-console.yml`, `docker/docker-compose.internal-database-console.yml`, `docker/docker-compose.internal-redis-console.yml`, `docker/docker-compose.encrypted-rides-console.yml`. Use the same complete overlay list for subsequent operations and backup orchestration; do not inadvertently recreate a service using the original plaintext configuration. Do not combine with development overlays. Original named volumes are not removed by these files. Never use destructive volume cleanup as a migration method.

## Mandatory live acceptance

The API listener must refuse to start if the strict SSLContext is unavailable. The health probe checks the actual hybrid group and ML-DSA signatures. Run `docker/backend/internal-api-acceptance.sh` from the appropriate private network against the backend and console with their respective client credentials. Verify the proxied HTTPS endpoints and live WebSockets separately; a direct API probe does not test Nginx.

From an authorized staging container on each relevant network, use the actual client libraries and certificates to verify the PostgreSQL and Redis handshakes. Use `openssl s_client -starttls postgres` for PostgreSQL and a direct TLS connection for Redis, with `-groups X25519MLKEM768 -sigalgs mldsa65 -verify_hostname db` or `redis`, the service's CA and authorized client certificate. Require the negotiated hybrid group, ML-DSA-65 signature, TLS 1.3 and successful certificate verification. Check negative cases using a classical-only group, no client certificate, an unrelated trust-domain certificate and an unencrypted connection. Require actual application queries to work as well: successful `pg_isready` alone is not proof of client authentication. Inspect the active configuration and library versions. Repeat after any TLS dependency upgrade or CA rotation.

Local verification passed for the ML-DSA-65 release-signature CLI using temporary encrypted keys, including modified-artifact, incorrect-target and rollback rejection. Backend Python compilation, architecture boundaries, shell syntax and JavaScript syntax checks also passed. Private TLS negotiation, certificate issuance, backup restoration, encrypted ride migration and production Compose runtime remain unverified. The console JavaScript budget failure has been resolved without changing its limit (167700/170000 gzip bytes). The release remains blocked until backend dependencies, Docker/Nginx, desktop, Android and iOS builds and actual native device handshakes pass. See [remaining release acceptance](POST_QUANTUM_RELEASE_ACCEPTANCE.md) for private map gateway deployment, native storage, offline trust replacement and signed release staging. No compatibility fallback should be silently enabled.

## Offline release signatures

`frontend/tools/release-signature.mjs` signs a canonical, domain-separated manifest containing target, monotonic release sequence, filename, byte length and SHA-512 artifact digest. It verifies with ML-DSA-65 and rejects incorrect targets, signatures, digests and sequences below a supplied trusted minimum. Generate an offline ML-DSA-65 signing key with encrypted PKCS#8 storage using OpenSSL. Keep the high-entropy passphrase in an independently protected file. Publish only the public key through a separately authenticated trust channel and install it in the verifier before accepting artifacts.

```sh
node frontend/tools/release-signature.mjs sign /offline/release.key /offline/passphrase skaters-linux.tar.gz skaters-linux.manifest.json linux-x86_64 1
node frontend/tools/release-signature.mjs verify /trusted/release.pub skaters-linux.tar.gz skaters-linux.manifest.json linux-x86_64 1
```

Store the last accepted sequence in trusted persistent state and enforce it on subsequent installs. Verify and install the same immutable artifact from a protected staging directory; a verification command cannot prevent a later file replacement. Detached signing is an independent operator tool, not an integrated native updater or a replacement for platform code-signing requirements. No production signing keys were generated or stored in this repository.

## Upstream references

- Python SSL: https://docs.python.org/3.15/library/ssl.html
- Uvicorn TLS configuration: https://uvicorn.dev/deployment/
- PostgreSQL 18 SSL settings: https://www.postgresql.org/docs/18/runtime-config-connection.html
- Redis TLS groups: https://redis.io/docs/latest/operate/oss_and_stack/management/security/encryption/
- age hybrid encryption: https://github.com/FiloSottile/age
