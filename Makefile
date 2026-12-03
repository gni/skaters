.DEFAULT_GOAL := all
.PHONY: all build up dev down logs test lint migrate upgrade frontend-dev frontend-build frontend-typecheck dev-certs check-tls prod-build prod-up prod-down prod-logs security-check security-audit security-compose security-ci security-osv

COMPOSE ?= docker compose
DEV_ENV ?= .env.compose.dev
PROD_ENV ?= .env.compose.prod
PYTHON ?= python3
DOCKER_DIR := docker
COMPOSE_ROOT = $(COMPOSE) --project-directory .
COMPOSE_BASE = -f $(DOCKER_DIR)/docker-compose.yml
DEV_COMPOSE = $(COMPOSE_ROOT) --env-file "$(DEV_ENV)" -p skaters-dev $(COMPOSE_BASE) -f $(DOCKER_DIR)/docker-compose.dev.yml
PROD_COMPOSE = $(COMPOSE_ROOT) --env-file "$(PROD_ENV)" $(COMPOSE_BASE)
PQ_DEV_COMPOSE = $(PYTHON) $(DOCKER_DIR)/backend/dev-pq-compose.py $(COMPOSE_ROOT) --env-file .skaters-dev-pq/compose.env -p skaters-dev-pq $(COMPOSE_BASE) -f $(DOCKER_DIR)/docker-compose.dev-pq.yml

.PHONY: dev-pq-init dev-pq dev-pq-down dev-pq-logs pq-check dev-pq-certs-renew dev-certs-renew
dev-pq-init:
	$(PYTHON) $(DOCKER_DIR)/backend/dev-pq-init.py

dev-pq-certs-renew:
	$(MAKE) dev-pq-down
	$(PYTHON) $(DOCKER_DIR)/backend/dev-pq-init.py --renew

dev-pq: dev-pq-init
	$(PQ_DEV_COMPOSE) config --quiet
	$(PQ_DEV_COMPOSE) build backend migrate frontend
	$(PQ_DEV_COMPOSE) up -d --wait db redis
	$(PQ_DEV_COMPOSE) run --rm --no-deps migrate
	$(PQ_DEV_COMPOSE) exec -T -u postgres db psql -X -U postgres -d skaters --set=ON_ERROR_STOP=1 --file=/run/skaters-policy/postgres-dev-runtime.sql
	$(PQ_DEV_COMPOSE) up -d --no-deps --wait backend
	$(PQ_DEV_COMPOSE) up -d --no-deps --wait frontend
	$(PYTHON) $(DOCKER_DIR)/backend/dev-pq-check-public.py
	@printf '\n%s\n' 'PQ development stack is ready: https://localhost:3443' 'Logs: make dev-pq-logs' 'Stop: make dev-pq-down'

dev-pq-down:
	$(PQ_DEV_COMPOSE) down

dev-pq-logs:
	$(PQ_DEV_COMPOSE) logs -f

pq-check:
	$(PQ_DEV_COMPOSE) exec -T backend python -m app.internal_api probe backend
	$(PQ_DEV_COMPOSE) exec -T backend python -m app.dev_pq_check
	@groups=$$($(PQ_DEV_COMPOSE) exec -T -u postgres db psql -X -U postgres -d skaters --set=ON_ERROR_STOP=1 --tuples-only --no-align --command='SHOW ssl_groups') && test "$$groups" = 'X25519MLKEM768' || { printf '%s\n' 'Database hybrid group policy not established' >&2; exit 1; }
	@printf '%s\n' 'Database hybrid group policy verified: X25519MLKEM768'
	$(PYTHON) $(DOCKER_DIR)/backend/dev-pq-check-public.py

all: up

build:
	$(DEV_COMPOSE) build

up: dev-certs
	$(DEV_COMPOSE) up -d --build

dev: dev-certs
	$(DEV_COMPOSE) up --build

prod-build:
	$(PROD_COMPOSE) build

prod-up: check-tls
	$(PROD_COMPOSE) up -d --build

prod-down:
	$(PROD_COMPOSE) down

prod-logs:
	$(PROD_COMPOSE) logs -f

dev-certs:
	$(PYTHON) $(DOCKER_DIR)/backend/dev-certs.py

dev-certs-renew:
	$(MAKE) down
	$(PYTHON) $(DOCKER_DIR)/backend/dev-certs.py --renew

check-tls:
	@for file in certs/fullchain.pem certs/privkey.pem; do \
		if [ ! -f "$$file" ] || [ ! -r "$$file" ] || [ ! -s "$$file" ]; then \
			printf '%s\n' "Missing, empty, or unreadable TLS file: $$file" 'See frontend/README.md (Docker with HTTPS) to set up certificates.' >&2; \
			exit 1; \
		fi; \
	done

down:
	$(DEV_COMPOSE) down

logs:
	$(DEV_COMPOSE) logs -f

frontend-dev:
	cd frontend && npm run dev

frontend-build:
	cd frontend && npm run build

frontend-typecheck:
	cd frontend && npm run typecheck

.PHONY: sync-types check-api-types
sync-types:
	PYTHON="$(PYTHON)" sh scripts/sync-api-types.sh

check-api-types:
	PYTHON="$(PYTHON)" sh scripts/sync-api-types.sh --check

.PHONY: check-boundaries check-architecture
check-boundaries:
	$(PYTHON) backend/check_module_boundaries.py
	$(PYTHON) -c 'import os, sys; from importlinter.cli import lint_imports; os.chdir("backend"); sys.path.insert(0, os.getcwd()); sys.exit(lint_imports())' .importlinter --no-cache
	node frontend/tools/check-boundaries.mjs

check-architecture: check-boundaries check-api-types frontend-typecheck

test:
	$(PYTHON) -B backend/run_security_tests.py

security-check: test frontend-build
	@test -z "$$(find frontend/dist -type f -name '*.map' -print -quit)" || { printf '%s\n' 'Unexpected source map in the production build.' >&2; exit 1; }

security-audit:
	cd frontend && npm audit --audit-level=high
	$(PYTHON) -m pip_audit --disable-pip --require-hashes -r backend/requirements.lock

security-ci:
	$(PYTHON) -m pip check
	$(MAKE) security-check
	$(MAKE) security-audit
	$(MAKE) security-osv

security-osv:
	@status=0; \
	$(COMPOSE_ROOT) -f $(DOCKER_DIR)/docker-compose.osv.yml run --rm osv-frontend || status=1; \
	$(COMPOSE_ROOT) -f $(DOCKER_DIR)/docker-compose.osv.yml run --rm osv-backend || status=1; \
	exit $$status

security-compose:
	$(PROD_COMPOSE) --profile jobs --profile maintenance config --quiet
	$(DEV_COMPOSE) --profile jobs --profile maintenance config --quiet

lint:
	$(DEV_COMPOSE) exec backend ruff check --fix . && $(DEV_COMPOSE) exec backend ruff format .

migrate:
	@printf '%s' 'Enter migration message: '; \
	IFS= read -r msg && test -n "$$msg" && \
	$(DEV_COMPOSE) exec backend alembic revision --autogenerate -m "$$msg"

upgrade:
	$(DEV_COMPOSE) up -d --wait db
	$(DEV_COMPOSE) run --rm --no-deps migrate