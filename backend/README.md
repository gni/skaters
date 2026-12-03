# Backend security operations

Documentation: [Location fanout](../docs/backend/LOCATION_FANOUT.md) and [Data ES integration](../docs/backend/integrations/DATA_ES_SYNC.md).

## Administrator MFA

Apply the database migrations and configure `SKATERS_ADMIN_MFA_KEY` before enabling administrator access. Set it exclusively in the private backend runtime environment (for Compose, `backend/.env.console`). Generate a dedicated Fernet key in a private terminal with the backend Python environment:

```sh
python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
```

Keep the same MFA encryption key across private backend instances. Do not configure this key in public backend instances. Store it in the deployment secret store and keep a protected recovery copy separate from database backups. Do not commit it or reuse the JWT, Redis, or email-queue key. Replacing the encryption key without re-enrolling administrators makes existing factors unreadable.

From a trusted operator terminal, enroll an existing active administrator:

```sh
docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml -f docker/docker-compose.console.yml exec console-backend python -m app.manage_admin_mfa enroll
```

Enter the displayed setup key into an authenticator and confirm a code in the terminal. Do not save or share the setup output. Enrollment revokes existing sessions.

### Private administrator sign-in

Administrator access is available exclusively through the separately deployed private console. The former hidden public login path is no longer supported.

Follow [the private console deployment guide](../PRIVATE-CONSOLE.md) to configure its dedicated HTTPS origin, independent signing key, private environment and restricted network access.

The public service rejects administrator authentication and does not register moderation endpoints. The private service requires an administrator account, password and fresh authenticator code. Never publish the private console through the public reverse proxy.

Deploy matching frontend and backend versions together. Administrators must authenticate again after migrating to the private console.

For a lost or compromised authenticator, verify the administrator's identity through your operator recovery process, then run the same command with `rotate` instead of `enroll`. Rotation replaces the factor and revokes all sessions for that administrator. Email password reset changes only the password; it cannot replace the authenticator. There is no browser-side MFA bypass or recovery-code fallback.

## Emergency JWT signing-key rotation

Use this procedure when the production `SECRET_KEY` may have been disclosed. This is a coordinated maintenance operation. All users will be signed out. Do not reuse a compromised signing key as `PREVIOUS_SECRET_KEY`.

1. Verify that a recent encrypted PostgreSQL backup can be restored, using the backup and restore-check commands documented below. Confirm administrator credentials and MFA access are available.
2. Build the updated backend image before the maintenance window: `docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml build backend`. Confirm the image includes `app.revoke_all_sessions`.
3. Stop browser ingress and the API while keeping PostgreSQL running: `docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml stop frontend backend`. This also terminates existing API WebSocket connections.
4. Generate a new random signing key using a trusted secret-management process. Replace `SECRET_KEY` in `backend/.env` securely. Unset `PREVIOUS_SECRET_KEY` and `PREVIOUS_SECRET_KEY_EXPIRES_AT` if the previous signing key is compromised. Keep `SKATERS_ADMIN_MFA_KEY` unchanged. Never paste signing keys into commands, logs, tickets, or Git.
5. With the API stopped and PostgreSQL available, execute `docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml run --rm --no-deps backend python -m app.revoke_all_sessions --confirm` from a private interactive terminal. The command requires typing `REVOKE ALL SESSIONS`. Without `--confirm`, it only counts stored sessions.
6. Restart services with the new configuration: `docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml up -d --force-recreate backend frontend`. Verify readiness, normal sign-in, administrator MFA and session refresh. Previously issued refresh tokens must no longer work.
7. If the historical `DATABASE_URL` contained real database credentials, rotate those credentials separately. Coordinate the rotation with the database roles used by the API and migration service.

Revocation deletes authentication session records and their dependent spent-refresh-token records. It preserves user accounts, passwords and administrator MFA enrollments. Do not run the confirmed revocation during routine verification.

## HTTPS session cookie migration

Secure deployments use `__Host-` names for access and refresh cookies. Switch all backend instances together: old instances expect the legacy names, and new instances do not accept them. Users must sign in again. Successful sign-in and sign-out expire the old host-only cookies. Keep any custom `ACCESS_TOKEN_COOKIE_NAME` unchanged during the migration so the backend can identify the legacy cookies. Local HTTP development retains the unprefixed defaults.

## Security gate and backups

Run `make security-ci PYTHON=/path/to/venv/bin/python` after installing the hash-pinned backend dependencies, `pip-audit`, and the frontend lockfile dependencies. Configure the CI host to require this command before merge; the Make target does not enforce branch protection on its own.

To back up PostgreSQL, run `bash docker/backend/postgres-backup.sh backup RECIPIENT_FILE OUTPUT.dump.age`. Verify the archive on an authorized machine with `bash docker/backend/postgres-backup.sh restore-check IDENTITY_FILE INPUT.dump.age`. The restore check uses a disposable PostgreSQL container with networking disabled; it does not write to the production database. Keep the age identity separate from the archives and store the encrypted archives off-host. A successful check confirms the archive can be restored and expected tables exist; it does not verify that every application workflow works after recovery.

## Production database roles

Set `POSTGRES_RUNTIME_PASSWORD` to a separate secret from `POSTGRES_APP_PASSWORD`. For a fresh database or an existing volume being upgraded, run the `migrate` service first. Then apply `docker/backend/postgres-runtime-role.sql` once as a PostgreSQL administrator connected to `skaters`, and enable login for `skaters_runtime` with the matching runtime password. Use an interactive password prompt rather than putting the password in shell history. Start the API and workers only after provisioning. The API and workers use the runtime login; Alembic uses the owner login.

## Admin MFA key rotation

For planned rotation, set the new `SKATERS_ADMIN_MFA_KEY` and the old key as `SKATERS_PREVIOUS_ADMIN_MFA_KEY` in the private API environment. Update all private API instances together. A successful MFA login rewrites an enrollment still encrypted with the previous key. Keep the previous key until all such enrollments have been rewritten or replaced. If a key may have been compromised, do not retain it as a fallback; replace affected TOTP enrollments.

For external PostgreSQL, set `REQUIRE_POSTGRES_TLS_VERIFY_FULL=true` for the API, workers, and migration process. In each `DATABASE_URL`, use the database hostname and set `sslmode=verify-full` and `sslrootcert` to the mounted provider CA path. Mount the CA in each process that connects. The bundled Compose database does not enable this setting by default.

### Verification and password reset delivery

Verification and password reset requests require SMTP and `SKATERS_EMAIL_QUEUE_ENABLED=1` by default. The API stores the encrypted delivery job and its challenge in one transaction. The email worker sends current challenges using the same `SKATERS_EMAIL_QUEUE_KEY`. The verification status endpoint checks configuration, not worker health.

For local development only, `SKATERS_ALLOW_NONDURABLE_EMAIL=1` permits direct delivery when the queue is disabled. That mode can lose delivery after a challenge commits and should not be used in production.


## Completing production security deployment

### Existing PostgreSQL databases

The PostgreSQL init scripts configure search paths only when creating new roles. After provisioning `skaters_runtime`, apply the following to existing databases using an authorized PostgreSQL administrator:

```sh
docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml exec -T db \
  psql -X --set ON_ERROR_STOP=1 --username=postgres --dbname=skaters \
  < docker/backend/postgres-existing-role-hardening.sql
```

Confirm that both `skaters_app` and `skaters_runtime` exist before applying the SQL. The changes take effect for new database sessions; restart the API, workers, and migration processes as appropriate. The Alembic revision `4d0c8f29a7b1` separately hardens `public.record_logbook_visit()`; deploy that migration using the existing controlled migration procedure. Verify actual grants and ownership separately. Never run the staging sanitizer against production.

### Staging databases without production personal data

Do not directly restore a production archive to a network-connected staging environment. The following command restores the encrypted source archive inside a disposable PostgreSQL container with no networking, clears application tables, and creates a separately encrypted, empty-data staging archive:

```sh
bash docker/backend/postgres-staging-export.sh \
  PRIVATE_BACKUP_IDENTITY.txt production.dump.age \
  STAGING_RECIPIENTS.txt staging-empty.dump.age
```

The source remains encrypted outside the isolated container. The staging archive preserves the database schema and Alembic version, but no application table rows. Large objects are excluded. Restore the sanitized archive to staging, then add synthetic accounts and locations. Use separate staging secrets, email destinations, database credentials and external-service accounts. Review any unusual database objects or future schema additions before treating exports as safe. Keep source archives and private keys outside version control.

### DNS email authentication and certificate issuance

Publish CAA records for the actual public website domain using the certificate authorities your TLS provider authorizes. Publish exactly one SPF record at each real outbound-mail domain, enabling only the sender systems in use. Configure and activate the DKIM selectors issued by your mail provider. Publish DMARC with `p=quarantine` or `p=reject`, ideally at 100% enforcement, after validating that legitimate mail passes SPF/DKIM alignment. The real records depend on the domains, certificate authority, and email provider; do not copy example record contents into production.

Check published records with:

```sh
python3 docker/backend/check_dns_security.py WEB_DOMAIN MAIL_DOMAIN DKIM_SELECTOR [ANOTHER_SELECTOR ...]
```

This check requires `dig`. It verifies DNS record presence and selected policy properties, not successful mail delivery, DNSSEC, certificate issuance, or real-world SPF/DKIM alignment. Confirm those separately with your mail provider and a delivered message's Authentication-Results headers.

### Runtime configuration validation

Build the updated production images, then run `nginx -t` inside the frontend image before release:

```sh
docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml build frontend backend
docker compose --project-directory . --env-file .env.compose.prod -f docker/docker-compose.yml \
  run --rm --no-deps --entrypoint nginx frontend -t
```

Run Alembic against an authorized disposable PostgreSQL instance before production deployment, then deploy migrations using the normal controlled process. Check that `/api/readyz` is not externally accessible, that the internal backend readiness probe still works, that invalid Host headers are rejected, and that real frontend API routes do not rely on trailing-slash redirects. Run `make security-ci` with installed hash-pinned dependencies. Syntax checks alone are not a substitute for these runtime checks.


## Local development credentials and database role

From the repository root, run `python3 docker/backend/prepare-dev-env.py` before starting development Compose. This creates any missing `POSTGRES_RUNTIME_PASSWORD` and `SKATERS_REDIS_PASSWORD` values in the Git-ignored `.env.compose.dev` file and restricts its permissions to the current user. Existing nonempty values are preserved and secret values are not printed. Keep `backend/.env.dev` configured with a separate development-only `SECRET_KEY`.

Development Compose runs the `dev-runtime` one-shot service after Alembic migrations. That service provisions or updates the `skaters_runtime` login, grants only application runtime privileges, and must succeed before the backend starts. It can be rerun on an existing development database. This automatic provisioning is development-only: production still requires explicit authorized database-role provisioning.

Run `docker compose --project-directory . --env-file .env.compose.dev -p skaters-dev -f docker/docker-compose.yml -f docker/docker-compose.dev.yml config --quiet` to validate interpolation. Then start the development stack using the documented Compose or Make workflow. Docker and PostgreSQL must be installed for runtime verification.
