# Skaters frontend

Documentation: [Static demo](../docs/frontend/DEMO.md) and [public offline shell](../docs/frontend/PUBLIC_OFFLINE_SHELL.md).

## Local development

Run the FastAPI backend on port 8000, then start Vite from the repository root:

```sh
cd frontend
npm ci
npm run dev
```

Open `http://localhost:3000`. If the backend runs at a different address, set `API_PROXY_TARGET` in `frontend/.env.local`. Live location requires HTTPS.

## Docker with HTTPS

From the repository root, configure `backend/.env.dev` and `.env.compose.dev` as described in the root README. The development stack uses PostgreSQL and separate development credentials.

From the repository root, generate local development certificates if they are missing:

```sh
make dev-certs
```

The Docker OpenSSL helper creates or validates the isolated certificate in `.skaters-dev-tls/public/`. Existing certificates are retained unless explicitly renewed with `make dev-certs-renew`.

Both files must be readable by the service that uses them. Keep the private key restricted to the required user. Establish trust in the certificate on the client before using HTTPS or browser geolocation. For other hostnames or LAN addresses, provide an appropriate certificate. Production requires its own trusted TLS certificate; generation is never triggered automatically by starting either stack.

### Launch development

After configuring the development environment files as described in the root README, run from the repository root:

```sh
make dev-certs && \
  docker compose --project-directory . --env-file .env.compose.dev -p skaters-dev -f docker/docker-compose.yml -f docker/docker-compose.dev.yml up --build
```

The certificate helper uses Docker and Python 3. The `&&` prevents the stack from starting if certificate preparation fails.

Alternatively, use Make:

```sh
make dev
```

Open `https://localhost:3000` after establishing certificate trust. To stop the development stack without deleting the database volume:

```sh
docker compose --project-directory . --env-file .env.compose.dev -p skaters-dev -f docker/docker-compose.yml -f docker/docker-compose.dev.yml down
```

Or run `make down`.

For planned rotation, deploy the same new `SECRET_KEY` to every API instance in a coordinated restart. Set `PREVIOUS_SECRET_KEY` to the old key and `PREVIOUS_SECRET_KEY_EXPIRES_AT` to a short, timezone-aware UTC deadline. The API signs with the new key and accepts old access tokens and tab bindings only until that deadline, subject to normal session checks. Remove both previous-key settings after the window. If the old key was compromised, do not configure an overlap: replace the key and revoke database-backed sessions. Key rotation alone does not revoke them.

## Build

Run `npm run typecheck` or `npm run build` from `frontend/`. The build writes to `frontend/dist/`.
