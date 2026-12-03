# Post-quantum security

Status: partial implementation with local hybrid TLS verification. Production and native runtime acceptance are required before release. Whole-application post-quantum security is not established.

## Verification results

- Local Node.js TLS negotiation using OpenSSL 3.5.9 succeeded with X25519MLKEM768, TLS 1.3, AES-256-GCM and successful certificate verification.
- Classical-only X25519 and TLS 1.2 handshakes were rejected by the local TLS listener.
- Frontend TypeScript checking, public frontend production build, frontend import boundaries, backend Python compilation, backend module boundaries and Git whitespace checks passed.
- The private console build failed its existing compressed JavaScript budget: 211615 bytes against a limit of 170000 bytes. The budget has not been relaxed.
- Python cryptography runtime checks, production Nginx validation and native builds remain unverified because the required dependencies and toolchains are unavailable in the implementation environment.
- The local TLS handshake does not establish production Nginx or native device compatibility.

## Private deployment extension

The opt-in private deployment adds ML-DSA-65 certificate issuance, strict hybrid internal API, PostgreSQL and Redis TLS configuration, encrypted-volume preflight, application-layer GPS history encryption and migration, hybrid backup recipient enforcement and detached ML-DSA release signing. These changes are not enabled in the original production Compose configuration. See [Private post-quantum deployment](PRIVATE_POST_QUANTUM_DEPLOYMENT.md) for staging, migration, acceptance and residual limitations. Production runtime and native acceptance remain outstanding.

## Threat model

Protect recorded network traffic against future attacks on classical public-key key exchange, strengthen symmetric encryption of authentication secrets, and preserve the existing server-side authorization model. Post-quantum key exchange does not make compromised endpoints, weak passwords, malicious infrastructure administrators, or stolen session credentials safe.

## Cryptographic policy

| Area | Policy |
| --- | --- |
| Public HTTPS and private console | TLS 1.3 with X25519MLKEM768 as the only configured key exchange group |
| Production TLS record encryption | AES-256-GCM or ChaCha20-Poly1305 |
| Desktop HTTP, maps and WebSocket transport | Rustls AWS-LC provider restricted to the hybrid group and TLS 1.3 cipher suites |
| Android and iOS | TLS 1.3 minimum; hybrid key exchange depends on the operating-system TLS provider and the receiving server |
| Access credentials | Existing HMAC-signed JWTs, with independent signing secrets generated from at least 32 random bytes in production |
| Refresh credentials | Existing 256-bit random secrets, server-side SHA-256 digests, rotation and replay detection |
| Passwords | Existing Argon2id hashing and legacy password-hash migration |
| Administrator authenticator enrollment | Version 2 envelope encryption using independent 256-bit data keys, AES-256-GCM and HKDF-SHA-256 context separation |
| Durable authentication email payloads | Versioned AES-256-GCM with authenticated timestamps and expiry checks |
| Android persistent session records | Existing Android Keystore AES-256-GCM |

ML-KEM is standardized by NIST FIPS 203. The TLS hybrid combines ML-KEM-768 and X25519 through the TLS implementation, not through an application-defined encryption handshake.

HMAC authentication does not need a public-key signature or a KEM merely because it is used for login. Retaining symmetric credentials preserves the existing browser cookie sizes, native credential protocol, session binding, revocation and MFA checks. Symmetric primitives still have security bounds; a 256-bit encryption key is not a claim that every property of the system has 256-bit quantum security.

## Transport requirements

Production Nginx must be linked to a TLS library supporting the X25519MLKEM768 group and TLS 1.3 cipher configuration. OpenSSL 3.5 or later supports the group. Verify the actual packaged Nginx build, not just the host OpenSSL version. An unsupported group must cause configuration or startup failure. Production session tickets, session caching and early data are disabled.

The development HTTPS and static demo HTTPS configurations also select the hybrid group. Local frontend-only HTTP development remains development-only and must not carry production credentials.

Current mobile clients use the platform TLS stack. Setting TLS 1.3 alone does not enforce ML-KEM. The production server's group restriction rejects clients that cannot negotiate the required hybrid group. Older browsers, Android devices, Apple devices, reverse proxies and monitoring clients may therefore fail to connect. Do not silently restore classical-only key exchange to make an incompatible client work. Release native clients only after verifying actual device handshakes.

If another reverse proxy, CDN, VPN gateway or load balancer terminates the public TLS connection, configure and verify the same policy at that termination point. The inner Nginx configuration cannot protect an earlier classical-only handshake.

## Deployment and migration

1. Inventory clients and TLS termination points. Confirm hybrid support on every supported production platform before deploying the strict policy.
2. Generate independent public and private signing keys with `openssl rand -hex 32`. Store them in the existing protected environment configuration, not Git. The production configuration validates key encoding and basic sanity; only the random generator establishes entropy. Keep the current JWT algorithm unless a separate coordinated algorithm migration is planned.
3. If an existing signing key is not compliant, schedule a credential rotation. Noncompliant previous keys are rejected by the strict configuration. Users with invalidated access credentials may have to authenticate again. Do not assume changing a signing key revokes every refreshable session. Use the existing explicit session revocation procedure where required.
4. Back up the database securely. Keep the current MFA wrapping key and any still-required previous key available during migration. The existing base64-encoded 32-byte key format is retained.
5. Deploy the new backend and all email workers together. New enrollment and email payload writes use AES-256-GCM. Legacy Fernet records remain readable. Old application versions cannot read new ciphertext. Avoid mixed-version writers and readers.
6. Existing MFA enrollments migrate during successful factor verification or through `python -m app.rewrap_admin_mfa` in the correctly configured private backend environment. Check the command's exit status and reported unreadable or concurrently changed records before retiring an old wrapping key. Never delete an old key while it is still needed for recovery.
7. Pending email jobs can expire or be read by the new workers. Drain or allow their existing bounded lifetimes to expire before rotating the email encryption key, since that subsystem does not retain previous keys.
8. Re-encrypting data does not protect historical ciphertext copies obtained before the migration. Apply backup retention and destruction policies independently.

The new encryption format authenticates its timestamp and subsystem context and uses random 96-bit GCM nonces. Legacy ciphertext compatibility is intentionally retained for migration; it is not evidence that old records already use AES-256.

## Acceptance checks

From an authorized machine with a compatible OpenSSL installation, check the deployed service using its actual DNS name and trusted CA. Replace the illustrative hostname with the deployment hostname.

```sh
openssl s_client -connect skaters.example:443 -servername skaters.example -verify_hostname skaters.example -verify_return_error -tls1_3 -groups X25519MLKEM768 -brief </dev/null
```

Require a successful, trusted handshake and a reported negotiated group of X25519MLKEM768. Repeat the check against the private console using its own hostname and trust configuration. Verify that a client offering only X25519 or TLS 1.2 fails to complete a handshake:

```sh
openssl s_client -connect skaters.example:443 -servername skaters.example -tls1_3 -groups X25519 -brief </dev/null
openssl s_client -connect skaters.example:443 -servername skaters.example -tls1_2 -brief </dev/null
```

Run the project compilation, architecture and deployment configuration checks. Verify new and legacy MFA records, wrapping-key rotation, email expiry, session renewal, revocation, login, map downloads and live location on real supported clients. Verify rejection of modified authenticated ciphertext and expired email payloads. Complete desktop, Android and iOS builds before release. A successful static check does not establish a successful hybrid handshake.

## Remaining security boundaries

This implementation is not full end-to-end post-quantum security. In particular:

- TLS certificates and certificate-chain signatures remain dependent on the configured PKI. Hybrid key exchange does not establish ML-DSA server authentication or protect against an active attacker capable of breaking the classical certificate signature.
- The default Compose backend, PostgreSQL and Redis connections still rely on isolated service networks rather than verified hybrid TLS. Encrypt and authenticate those links, including proxy-to-backend HTTP, before claiming whole-infrastructure coverage.
- External SMTP, email recipients, map providers and other third-party services do not inherit the first-party hybrid TLS policy. Email is not end-to-end encrypted by this implementation.
- Database volumes, Redis persistence, exported data, private ride databases and backups still require separately managed encryption, retention and access controls. Operating-system credential storage does not encrypt all application data.
- Native package signing, update signatures, certificate issuance and trust-store migration require their own post-quantum plans. No custom signature format or unsupported certificate algorithm is introduced here.
- Administrator TOTP and human-selected passwords retain their existing entropy and online verification limits. Existing rate limits, MFA, account isolation and sensitive-action authorization remain necessary.

Do not label the complete application quantum-safe until these boundaries have been addressed and verified. For more information about the underlying standards and implementations, see [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final), [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final), [Rustls cryptographic defaults](https://rustls.dev/docs/rustls/manual/_05_defaults/index.html) and the [Node.js TLS documentation](https://nodejs.org/api/tls.html).
