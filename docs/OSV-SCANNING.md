# OSV dependency scanning

Use the official OSV-Scanner v2.7.1 Docker image to check frontend and backend dependencies against known vulnerabilities.

## Scan both projects

```sh
make security-osv
```

## Continuous integration

The `make security-ci` target includes OSV scanning alongside the existing security checks. It requires Docker Compose in addition to the frontend and backend test dependencies.

GitHub Actions also runs both OSV scans on pushes, pull requests and manual workflow dispatch using `.github/workflows/osv-security.yml`.

A failed scan causes the CI job to fail. Inspect the reported vulnerability and update the affected dependency or document an appropriately reviewed exception.

## Scan individual projects

```sh
docker compose --project-directory . -f docker/docker-compose.osv.yml run --rm osv-frontend
docker compose --project-directory . -f docker/docker-compose.osv.yml run --rm osv-backend
```

The frontend scan reads `frontend/package-lock.json`. The backend scan reads `backend/requirements.lock` using the requirements.txt parser.

Both lockfiles are mounted read-only. The scanner does not access application environment files, private keys, databases, source trees or the Docker socket.

The combined Makefile target runs both scans and returns a nonzero exit status if either fails. OSV-Scanner requires network access and may transmit dependency names and versions to OSV.dev.

This scans application dependencies, not operating-system packages inside the production container images.
