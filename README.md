# Skaters

A self-hosted skateboarding platform for discovering skateparks, connecting with other skaters, planning meetups and recording rides.

Skaters is a personal side project developed in my spare time. Contributions are welcome. If you would like to contribute, please [open an issue](https://github.com/gni/skaters/issues) first so we can discuss your proposal before you start working on it.

## Features

- Skatepark discovery, search, favorites and check-ins
- Skater profiles, friendships and blocking
- Meetups and temporary location sharing
- Live location with permission controls
- Guardian pairing and youth account protections
- Ride recording and personal ride history
- Offline and native application support (in development)

## Stack

| Component | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite |
| Backend | Python, FastAPI |
| Database | PostgreSQL, SQLAlchemy, Alembic |
| Cache and jobs | Redis |
| Mobile | Capacitor, Kotlin, Swift |
| Desktop | Tauri, Rust |
| Maps | OpenStreetMap-compatible services |

## Repository

- `backend/`: API, database models, migrations and workers
- `frontend/`: Web application
- `multiplatform/`: Mobile and desktop projects and documentation
- `docker-compose.yml`: Production service definitions
- `docker-compose.dev.yml`: Development overrides
- `Makefile`: Development and validation commands
- [`docs/`](docs/): Project documentation, architecture and technical specifications
- [Post-quantum security policy](docs/POST_QUANTUM_SECURITY.md): Cryptographic configuration, migration, client requirements and release acceptance

## Development

Requires Docker Compose and TLS certificates for local HTTPS. Bash and OpenSSL can generate the development certificates locally.

1. Copy the environment templates:

   ```sh
   cp .env.example .env.compose.dev
   cp backend/.env.example backend/.env.dev
   ```

2. Configure the passwords in `.env.compose.dev`. Generate Redis and application secrets with `openssl rand -hex 32`.

3. In `backend/.env.dev`, set `DATABASE_URL` to `postgresql+psycopg://skaters_runtime@db:5432/skaters`, set `DATABASE_PASSWORD` to the same value as `POSTGRES_RUNTIME_PASSWORD`, and generate a random `SECRET_KEY`.

4. Generate development TLS certificates if they are missing:

   ```sh
   make dev-certs
   ```

   Alternatively, run `bash scripts/generate-dev-certs.sh` directly. The script uses OpenSSL to create a self-signed certificate valid for 365 days for `localhost`, `127.0.0.1` and `::1`.

   It writes `certs/fullchain.pem` and `certs/privkey.pem` without overwriting existing files. Establish certificate trust on the client before accessing HTTPS or testing geolocation. Keep the private key protected and both files outside version control. Do not use the generated development certificate for public production deployment.

5. Start the stack:

   ```sh
   make dev
   ```

   Open https://localhost:3000.

### Start development directly with Docker Compose

Once the environment files are configured, run from the repository root:

```sh
bash scripts/generate-dev-certs.sh && \
  docker compose --env-file .env.compose.dev -f docker-compose.yml -f docker-compose.dev.yml up --build
```

The certificate script requires Bash and OpenSSL on the host when certificates are missing. If both TLS files already exist, it leaves them unchanged. No additional certificate-management software is needed.

Open https://localhost:3000 after establishing certificate trust in your browser or operating system. Add `-d` to the Compose command to run in the background.

Stop the development stack with:

```sh
docker compose --env-file .env.compose.dev -f docker-compose.yml -f docker-compose.dev.yml down
```

Alternatively, use `make down`. Database volumes are preserved.

### Frontend only

Run the API on port 8000, then:

```sh
cd frontend
npm ci
npm run dev
```

Open http://localhost:3000. Configure `API_PROXY_TARGET` in `frontend/.env.local` if the API uses another address.

## Validation

Run from the repository root:

```sh
make test
make frontend-build
make check-architecture
```

## Native applications

Capacitor projects target Android and iOS. Tauri targets Windows, macOS and Linux. Native compilation, integration and device acceptance are still pending. See the [native application handover](docs/multiplatform/HANDOVER.md).

## Deployment

Review the [self-hosting legal guide](docs/SELF-HOSTING-LEGAL.md) before enabling public or youth registration. Production registration is disabled by default. Administrator access uses a separate private console.

Keep environment files, TLS certificates, database files and production secrets out of Git.

## Author

[Lucian BLETAN](https://github.com/gni)