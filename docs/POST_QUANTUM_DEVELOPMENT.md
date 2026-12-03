# Isolated post-quantum development

Run from the repository root:

```sh
make dev-pq
```

The stack starts in detached mode. Startup verifies the public hybrid TLS handshake and rejection of classical-only key exchange before printing the application URL and returning control to the terminal. If verification fails, inspect the running services with `make dev-pq-logs`.

Open `https://localhost:3443` using a browser supporting X25519MLKEM768. The generated self-signed localhost certificate is `.skaters-dev-pq/public/fullchain.pem`; explicitly trust that local development certificate in the appropriate OS/browser trust store. Do not disable certificate verification globally. Public certificate authentication is classical ECDSA for browser compatibility; the key exchange is hybrid post-quantum.

Prerequisites: local Docker Engine, modern Compose (supporting `!override`) and Python 3. All development certificate generation and verification uses the dedicated Alpine 3.23 Docker OpenSSL helper, which checks actual ML-DSA-65 support. System OpenSSL is not required. The helper uses the operator UID/GID, no network during issuance, and mounts only the isolated development credential directory. The public handshake probe uses host networking. Container image downloads and builds require network access. PostgreSQL 18.7 and Redis 8.12.0 runtime compatibility still requires live acceptance.

`make dev-pq-init` creates separate development-only credentials in a private, ignored `.skaters-dev-pq` directory. It validates existing credentials and never silently replaces them. Do not share or commit this directory. The host parent is mode 0700 because development leaf identities must be readable by the different container UIDs through individual mounts. This is not the production key-provisioning procedure. The one-time private CA signing keys are discarded after issuing the development identities. Expired identities require deliberate replacement using `make dev-pq-certs-renew`. It stops only the PQ development project without deleting volumes, stages and verifies an entirely new certificate set in Docker, and preserves existing database passwords, authentication signing keys, MFA key and ride-encryption key byte-for-byte. Then run `make dev-pq` and trust the new localhost certificate. Do not start concurrent development launches during renewal. If interrupted during publication, the `.previous` directory is retained and automatic startup refuses to overwrite credentials until the operator resolves the interruption.

The `skaters-dev-pq` Compose project uses separate database and Redis volumes, a separate network subnet, generated high-entropy signing keys, required AES-256-GCM server ride encryption and strict private API/DB/Redis TLS. The Compose wrapper removes inherited interpolation variables so production shell credentials do not override the generated development configuration. Use a local development Docker context. Normal `make dev` is unchanged. The PQ stack builds the production-style public frontend rather than offering Vite hot reload; restart/rebuild to pick up source changes. The port is fixed to loopback 3443. No development account or superuser is automatically created; public development registration is enabled. Email delivery and external maintenance are not automatically provisioned.

With the stack running, execute the additional PQ readiness checks:

```sh
make pq-check
```

This invokes the private API readiness and certificate probe, checks PostgreSQL TLS and configured hybrid group, verifies required ride encryption configuration, and checks the public TLS handshake with a negative classical-only handshake. It does not replace full security acceptance. Redis readiness depends on its TLS connection and the backend readiness endpoint. It does not validate native apps, encrypted disks, backup restoration, external map services, the private admin console or production deployment. These remain separate configuration and acceptance tasks. Do not use real personal data in this development stack.

```sh
make dev-pq-logs
make dev-pq-down
```

Stopping retains all volumes and keys. No target deletes data. If a startup prerequisite fails, inspect the service logs and fix the incompatible runtime; there is no intentional fallback to classical-only internal TLS or plaintext. The development stack has been checked at source and Make dry-run level, but Docker and OpenSSL CLI were unavailable on the implementation host, so a live successful startup is not yet established.

## Normal development certificate lifecycle

`make dev` and `make up` now automatically provision or validate Docker-generated certificates in `.skaters-dev-tls`, independently from PQ development. Use `make dev-certs-renew` to stop only normal development and renew its localhost certificate, then `make dev` to restart. Both renewal commands preserve volumes and require you to trust the newly issued localhost certificate. Production continues to require independently provisioned `certs/` and `internal-pki/`; none of the development certificate commands read or replace those locations. Production rotation remains an explicit operator-controlled operation, not a build side effect.

## PostgreSQL ML-DSA compatibility

PostgreSQL's SCRAM channel-binding implementation can fail with `could not find digest for NID UNDEF` when the server certificate uses ML-DSA. This is a known upstream compatibility issue: https://www.postgresql.org/message-id/CAFjYY%2BJCCQeh03nzVG6Rs9MUgU_kOvhMbNaaS6kn_c4CcAZkTg%40mail.gmail.com . The isolated development overlay explicitly sets `channel_binding=disable` for migration, backend and worker connections. This removes the additional SCRAM-PLUS channel-binding protection, not TLS encryption or certificate validation. The database still requires TLS 1.3, the hybrid X25519MLKEM768 group, ML-DSA certificates, verified server hostname, role-matched client certificates and SCRAM-SHA-256 passwords. This is a development-only workaround, not a production security acceptance result. Production overlays are unchanged; require an upstream-compatible client/server combination and validate SCRAM channel binding before production rollout. No data reset or certificate renewal is necessary for this change.
