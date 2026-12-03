# Docker configuration

All Compose definitions, Dockerfiles, container configuration, database policies and Docker-specific deployment helpers are maintained here.

## Layout

- `docker-compose.yml`: Base production services.
- `docker-compose.dev.yml`: Normal development overrides.
- `docker-compose.dev-pq.yml`: Isolated post-quantum development overrides.
- `docker-compose.*.yml`: Optional deployment, demo, landing, browser test and security scanning configurations.
- `backend/`: Backend image, PostgreSQL and Redis policies, certificate tooling and deployment helpers.
- `frontend/`: Frontend images, Nginx configuration and Dockerfile-specific build exclusions.

## Development

Run commands from the repository root:

```sh
make dev
make down
make dev-pq
make pq-check
make dev-pq-down
```

Normal development uses HTTPS port 3000. Isolated PQ development uses HTTPS port 3443. Trust the appropriate development certificate before opening either application.

When invoking Compose directly, explicitly preserve the repository root as the project directory:

```sh
docker compose --project-directory . --env-file .env.compose.dev -p skaters-dev -f docker/docker-compose.yml -f docker/docker-compose.dev.yml config --quiet
```

Use the Make targets for PQ development so the isolated environment wrapper remains active. Existing Compose project names, data volumes, environment files and certificate directories are unchanged.

Backend and frontend source directories remain separate build contexts. The production frontend and console images use the `nginx_config` named BuildKit context to obtain their configuration from this directory. Use modern Docker Compose with BuildKit named-context support. The Dockerfile-specific `.dockerignore` files are evaluated against their respective source contexts.

Generated credentials and production secrets must remain outside this directory and outside version control. See the [development guide](../docs/POST_QUANTUM_DEVELOPMENT.md) and [private deployment guide](../docs/PRIVATE_POST_QUANTUM_DEPLOYMENT.md) for security requirements and acceptance procedures.
