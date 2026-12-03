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

From the repository root, create `backend/.env` from `backend/.env.example` if it does not already exist. Set `SECRET_KEY` to a random value generated with `openssl rand -hex 32`. The development stack uses PostgreSQL and reads its database passwords from `.env.compose.dev`.

From the repository root, generate local development certificates if they are missing:

```sh
make dev-certs
```

Without Make, run `bash scripts/generate-dev-certs.sh` directly. The script uses Bash and OpenSSL to generate a 365-day self-signed certificate for `localhost`, `127.0.0.1` and `::1`. It saves the certificate and matching private key at `certs/fullchain.pem` and `certs/privkey.pem`, respectively, and never overwrites existing files.

Both files must be readable by the service that uses them. Keep the private key restricted to the required user. Establish trust in the certificate on the client before using HTTPS or browser geolocation. For other hostnames or LAN addresses, provide an appropriate certificate. Production requires its own trusted TLS certificate; generation is never triggered automatically by starting either stack.

### Launch development

After configuring the development environment files as described in the root README, run from the repository root:

```sh
bash scripts/generate-dev-certs.sh && \
  docker compose --env-file .env.compose.dev -f docker-compose.yml -f docker-compose.dev.yml up --build
```

Bash and OpenSSL on the host are sufficient to generate missing certificates. Existing certificates are retained. The `&&` prevents Docker from starting if certificate preparation fails.

Alternatively, use Make:

```sh
make dev-certs && make dev
```

Open `https://localhost:3000` after establishing certificate trust. To stop the development stack without deleting the database volume:

```sh
docker compose --env-file .env.compose.dev -f docker-compose.yml -f docker-compose.dev.yml down
```

Or run `make down`.

For planned rotation, deploy the same new `SECRET_KEY` to every API instance in a coordinated restart. Set `PREVIOUS_SECRET_KEY` to the old key and `PREVIOUS_SECRET_KEY_EXPIRES_AT` to a short, timezone-aware UTC deadline. The API signs with the new key and accepts old access tokens and tab bindings only until that deadline, subject to normal session checks. Remove both previous-key settings after the window. If the old key was compromised, do not configure an overlap: replace the key and revoke database-backed sessions. Key rotation alone does not revoke them.

## Build

Run `npm run typecheck` or `npm run build` from `frontend/`. The build writes to `frontend/dist/`.
