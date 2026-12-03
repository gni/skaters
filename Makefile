.DEFAULT_GOAL := all
.PHONY: all build up dev down logs test lint migrate upgrade frontend-dev frontend-build frontend-typecheck dev-certs check-tls prod-build prod-up prod-down prod-logs security-check security-audit security-compose security-ci security-osv

COMPOSE ?= docker compose
DEV_ENV ?= .env.compose.dev
PROD_ENV ?= .env.compose.prod
PYTHON ?= python3
DEV_COMPOSE = $(COMPOSE) --env-file "$(DEV_ENV)" -f docker-compose.yml -f docker-compose.dev.yml
PROD_COMPOSE = $(COMPOSE) --env-file "$(PROD_ENV)" -f docker-compose.yml

all: up

build:
	$(DEV_COMPOSE) build

up: check-tls
	$(DEV_COMPOSE) up -d --build

dev: check-tls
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
	bash scripts/generate-dev-certs.sh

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
	$(COMPOSE) -f docker-compose.osv.yml run --rm osv-frontend || status=1; \
	$(COMPOSE) -f docker-compose.osv.yml run --rm osv-backend || status=1; \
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