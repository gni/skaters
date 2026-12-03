# Skaters Architecture

## 1. Governing principles

Skaters is a self-hosted modular monolith. The backend uses FastAPI, PostgreSQL and vertical slices. The frontend uses Vite, React, strict TypeScript and feature-based organization. Deploy one backend codebase, one background worker and a same-origin reverse proxy.

- No managed cloud SDKs, proprietary identity providers or hosted queue requirements.
- Use PostgreSQL, local SMTP, local storage and optional self-hosted Redis or Valkey.
- Organize code by business capability rather than global technical layers.
- Expose explicit typed contracts between business modules.
- Keep processes stateless with respect to durable user data, sessions, jobs and uploads.
- Treat OpenAPI as the canonical frontend HTTP contract.
- Preserve existing authorization, youth protections, privacy guarantees and transactional invariants during every migration.

## 2. Target repository structure

```text
skaters/
  docs/
    ARCHITECTURE.md
  backend/
    app/
      main.py
      config.py
      shared/
        db/
          base.py
          session.py
          unit_of_work.py
        events/
          bus.py
          outbox.py
        jobs/
          queue.py
          worker.py
        mail/
          port.py
          smtp.py
        security/
          password.py
          tokens.py
        http/
          middleware.py
          errors.py
        logging.py
      modules/
        auth/
        users/
        friends/
        guardians/
        location/
        meetups/
        skateparks/
        rides/
        admin/
    alembic/
    tests/
      modules/
    pyproject.toml
    requirements.txt
    requirements.lock
  frontend/
    src/
      main.tsx
      app/
        App.tsx
        router.tsx
        providers.tsx
        config.ts
      shared/
        api/
          generated.ts
          client.ts
        ui/
        layouts/
        hooks/
        utils/
        i18n/
        styles/
      features/
        auth/
        users/
        friends/
        guardians/
        location/
        meetups/
        skateparks/
        rides/
        admin/
      pages/
    package.json
    package-lock.json
    tsconfig.json
    vite.config.ts
  scripts/
    sync-api-types.sh
  Makefile
  docker/
    docker-compose.yml
    backend/
    frontend/
```

The tree describes the target, not a claim that all listed files already exist. Create a package only when it contains working code. Add a storage port and local disk adapter when a file-storage use case exists. Keep the existing Alembic directory and Docker entrypoints during migration rather than renaming them for cosmetic consistency.

## 3. Business module ownership

| Module | Responsibilities |
| --- | --- |
| auth | Registration, login, sessions, token rotation, password changes, password recovery, email verification and administrator authentication. |
| users | Account identity, profiles, public account summaries and account lifecycle. |
| friends | Friendship requests, accepted friendships, blocking and relationship eligibility. |
| guardians | Youth-initiated pairing, confirmation, revocation and authorized check-in visibility. |
| location | Live location permissions, broadcast authorization, WebSocket lifecycle and location privacy. |
| meetups | Temporary meetup pins, pin permissions, revisions and meetup directions. |
| skateparks | Park discovery, submissions, moderation operations, favorites, check-ins and logbook visits. |
| rides | Personal free rides, ride validation, idempotency and ride history. |
| admin | Privileged application operations, authorization policy and security audit access. |

Each module owns its persistence and invariants. The admin module orchestrates privileged use cases through the owning module's public contract rather than directly manipulating unrelated tables.

## 4. Backend vertical slices

Each module exposes a `public.py` contract, a `router.py` composition entrypoint, owned models and feature packages. Define typed events when a module actually publishes events.

```text
modules/auth/
  public.py
  models.py
  dependencies.py
  router.py
  features/
    register/
      endpoint.py
      handler.py
      repo.py
    login/
      endpoint.py
      handler.py
      repo.py
    refresh_token/
    change_password/
    password_reset/
    email_verification/
```

- Endpoints handle transport, dependency injection, request/response schemas and error mapping. No SQL or business orchestration in endpoints.
- Handlers own authorization-sensitive business rules, validation, transaction boundaries and event publication.
- Repositories contain persistence operations and never commit independently.
- Small slices may use a single `slice.py` when splitting would add unnecessary indirection (approximately fewer than 80 lines).
- Module-to-module calls use the target module's `public.py` only. Return immutable DTOs, typed values or Pydantic models, not ORM objects.
- Other modules must not import internal models, repositories, handlers or feature implementations.
- Shared packages must not depend on business modules. The application composition root wires module routers and infrastructure adapters.
- Use import-linter contracts to enforce these rules. Include the boundary check in local validation and CI.
- Cross-module operations requiring atomic authorization or revocation must preserve their existing transaction and locking guarantees. Do not replace a required atomic operation with an eventually consistent event.

## 5. Persistence and transactions

The target is one self-hosted PostgreSQL database with schema-per-module ownership, asynchronous SQLAlchemy sessions and explicit use-case transactions.

- New module schemas use owned tables and stable identifiers. Cross-module references use UUIDs without cross-schema foreign keys or joins in the final architecture.
- Workspace or tenant identifiers belong on tenant-owned tables. Define the actual ownership model before introducing workspace identifiers into personal or globally shared data.
- Use Alembic exclusively for database schema changes. Do not use metadata.create_all in production.
- Keep all existing migration revisions immutable. Add forward migrations for schema ownership, identifier changes or tenant ownership.
- Migrate existing integer IDs, foreign keys, triggers, indexes and database privileges deliberately. Never drop or recreate existing tables merely to reorganize Python code.
- Maintain account scoping, refresh-token replay containment, check-in/logbook consistency, friendship locking and share revision preconditions.
- The synchronous SQLAlchemy to AsyncSession conversion is an explicit migration stage, not a mechanical import rename. Do not block the event loop with synchronous persistence or password hashing.

## 6. Local infrastructure and jobs

Use Python Protocol interfaces for infrastructure I/O, with local implementations injected at the composition root.

- Mail uses standard SMTP behind a mailer port.
- Background jobs use a durable PostgreSQL-backed queue or the existing self-hosted Redis infrastructure. Prefer reusing existing durable delivery mechanisms over adding a second queue.
- Events are typed. Use a transactional outbox for durable cross-module side effects; in-process events are not a durability guarantee.
- Move long-running exports, email delivery, scheduled cleanup and other non-interactive work outside HTTP requests. Keep interactive operations bounded and cancellable when they need an immediate response.
- Run a standalone worker from the same backend codebase and image. Consolidate maintenance and email scheduling without removing delivery retries, locking or retention behavior.
- Store durable sessions in PostgreSQL or Valkey. Process-local WebSocket connections are transient transport state, not durable sessions.
- File uploads, if introduced, use a mounted volume behind a storage Protocol.
- External map tiles, geocoding and route computation must have explicit self-hosted configuration and local adapters. The fully self-hosted target must not require public OSM tile, Nominatim or Valhalla endpoints, externally hosted fonts or third-party SMTP services. Preserve required map attribution.

## 7. Authentication and security

- Retain Argon2id password hashing, existing compatible password verification, 15-character minimum for newly chosen passwords, secure rotating session tokens and server-side session revocation.
- Keep secure HttpOnly SameSite cookies, same-origin CSRF protections, bounded request bodies, WebSocket validation, administrator MFA and rate limiting.
- Validate permissions in dependencies and owning use-case handlers. A frontend feature switch is never an authorization boundary.
- Preserve youth restrictions, explicit guardian confirmation, sharing expiration, location precision reduction and account containment.
- Do not describe self-reported GPS or self-declared age as verified identity or presence.
- Fail closed when sensitive configuration or authorization cannot be verified.
- Never put credentials, tokens or precise location data into application logs.

## 8. Frontend features and dependencies

Each feature owns its API wrappers, query hooks, components and domain-specific utilities. Export its public interface through `index.ts`.

- `shared/` is domain-agnostic and never imports `features/`, `pages/` or `app/`.
- Features import shared packages or another feature's public `index.ts`, never its private implementation.
- Pages compose features and layouts and do not own server-state orchestration or raw HTTP requests.
- App wiring owns routes, providers and global composition.
- Keep TypeScript strict; avoid `any` and unsafe type assertions.
- Keep styling, accessibility, localization, map behavior and existing routes intact during relocation.
- Enforce import direction mechanically, including deep-import restrictions.

## 9. OpenAPI and state management

- Export OpenAPI through an offline backend command without enabling public API documentation or requiring a running database.
- Generate TypeScript API types and client bindings using openapi-typescript/openapi-fetch or Orval.
- Keep the generated file deterministic and committed. Never manually edit generated contracts.
- Provide a `make sync-types` command and a generated-contract freshness check.
- Feature API wrappers use the generated contracts and a shared HTTP transport that preserves cookie credentials, session binding, refresh behavior, CSRF headers and error mapping.
- Describe exceptional non-OpenAPI transports, including WebSockets and custom response headers, in explicitly typed adapters.
- Use TanStack Query for HTTP server state. Scope cache keys by authenticated account and clear private cache entries on logout or session replacement. Do not automatically retry unsafe mutations.
- Keep local form and modal state in components; filters and navigational pagination in URL state; theme and lightweight client session state in global providers.
- Live WebSocket updates may use bounded transient client state with explicit cleanup and expiration.

## 10. Configuration, deployment and observability

- Read backend environment configuration through `app/config.py` and frontend environment configuration through `src/app/config.ts`.
- Fail fast for required settings and validate configuration centrally. Do not scatter environment access through feature handlers.
- Maintain same-origin `/api` routing, HTTPS, static frontend assets, SPA fallback and existing WebSocket proxying.
- Vite is a development server only. Use the existing Nginx reverse proxy for static production assets rather than adding a second proxy.
- Keep the API, worker, PostgreSQL and optional Redis/Valkey self-hosted. Use persistent local volumes and local database backups.
- Provide `/api/health/live` and `/api/health/ready` at the public proxy boundary. Preserve existing health endpoint compatibility during migration.
- Emit structured logs with request correlation identifiers and existing secret redaction.
- Keep dependencies locked and preserve reproducible installation.

## 11. Validation and agent guardrails

- Every new API use case belongs to its owning vertical slice and has a corresponding typed frontend feature API when used by the UI.
- Regenerate OpenAPI contracts after route or schema changes.
- Use lightweight local syntax, type, formatting and boundary checks during structural work.
- Use focused unit tests for domain logic and Protocol adapters. PostgreSQL integration tests must exercise real PostgreSQL semantics, not SQLite substitutes.
- Use focused Vitest component tests for complex frontend behavior when warranted.
- During the current development-stage refactor, do not run Docker, production builds or extensive test suites. Do not introduce large new test suites without need.
- Preserve unrelated work, avoid destructive Git/database commands and never inspect or expose local secrets.
- Do not claim a migration, build, test or runtime check succeeded without observed evidence.

## 12. Migration sequence

This specification is the governing target. Existing code is not automatically compliant simply because it has been moved into a module directory.

1. Relocate coherent packages and establish the composition roots without changing API paths, wire formats, schema names or behavior.
2. Extract vertical slice handlers and repositories; replace legacy cross-module access with typed public interfaces.
3. Enforce module boundaries and migrate owned PostgreSQL schemas and identifiers through reviewed additive Alembic revisions. Introduce tenant scoping only with a defined tenancy model.
4. Convert persistence to asynchronous sessions, preserving locks, transaction behavior and bounded blocking work.
5. Reorganize frontend features, generate OpenAPI contracts and migrate HTTP server state into an account-scoped query cache.
6. Consolidate configuration, local I/O adapters, durable job processing and self-hosted map/routing services.
7. Remove transitional compatibility imports only after all callers have migrated. Verify dependency boundaries and perform targeted checks.

During migration, legacy public-schema tables, shared models, synchronous repositories, manual API types and direct module dependencies are temporary compatibility exceptions. Track and remove them explicitly. Do not introduce new dependencies on these legacy patterns. Preserve current data and security behavior ahead of cosmetic directory conformity.

## 13. Current implementation and remaining migration work

### Verified asynchronous HTTP persistence milestone

All nine HTTP domains now use request-scoped AsyncSession persistence. Live-location WebSocket authorization uses short-lived asynchronous database sessions. Password hashing, blocking Redis operations and external routing or SMTP calls are kept outside the event loop. Focused SQLite regressions cover authentication, refresh replay protection, concurrent session limits, password changes, recovery, guardian pairing, location revocation, meetup renewal and account-scoped operations. Backend and frontend boundary checks, generated OpenAPI freshness and TypeScript compilation pass.

This completes HTTP AsyncSession adoption, not full persistence isolation. Duplicate synchronous repository implementations, compatibility exports and cross-domain authorization SQL still require review. Cross-domain ORM relationships have been removed. Synchronous worker and operator processes remain supported. Real PostgreSQL locking, concurrency, migration and deployment verification are outstanding.

### Earlier implementation baseline

All nine domain routers now delegate to feature slices. Repositories and ORM models are domain-owned files. Public contracts cover account snapshots and locking, friendship eligibility and locking, skatepark activity, favorites, logbook, check-in snapshots, moderation, and bilateral location and meetup revocation. Revocation is asynchronous and remains transactional. The five largest feature slices now separate transport from use-case execution. Guardian pairing reads retain a single atomic authorization query. Smaller slices still combine endpoint, handler and persistence logic where appropriate. Shared database sessions, transaction lifecycle, HTTP middleware, error handling and password hashing now have dedicated infrastructure modules. Frontend routing is separated from application providers. Business modules now use domain-local model imports and authenticated principal DTOs. The direct boundary checker rejects legacy persistence facade imports inside modules. The shared model registry, unit of work, cross-domain relationships and security-sensitive integration queries remain transitional exceptions.

The frontend has feature entrypoints, feature-owned screens, thin pages, generated OpenAPI types and a shared generated HTTP client supporting JSON reads and writes. TanStack Query now manages countries, logbook history, moderation, email verification status, guardian pairings, friendships, blocked accounts, location viewers, ride history and details, skatepark viewport results, favorites, activity and meetup pins. Private query keys are account-scoped, session changes explicitly evict private caches, reads support cancellation and unsafe mutations are not automatically retried. Ordinary feature API operations use the generated client, which delegates to the existing session-bound and CSRF-protected transport. Session bootstrap, refresh, logout, capabilities and revision-checked sharing retain their specialized transport. Forms, credentials, GPS recordings, IndexedDB drafts, navigation state and transient WebSocket positions remain outside the general server-state cache. The frontend geocoder remains a feature adapter. Static boundary and TypeScript checks pass; browser-level cache isolation, recording recovery and expiry behavior still require targeted runtime verification.

`make check-boundaries` runs the direct backend and frontend import checks plus ten import-linter contracts covering all nine domains and shared infrastructure. These checks enforce direct import boundaries but cannot prove complete persistence isolation while compatibility facades remain. Install `backend/requirements-architecture.txt` in the development Python environment, the frontend application dependencies and the separate generator dependencies in `frontend/tools/openapi` before running `make check-architecture`.

The Compose worker service uses `python -m app.worker`. The existing `maintenance` and `jobs` profiles select the same service. Set `SKATERS_MAINTENANCE_EXTERNAL=1` for worker-owned cleanup, `SKATERS_EMAIL_QUEUE_ENABLED=1` for durable email delivery, or both for a combined worker. At least one must be enabled. With external maintenance disabled, the API retains its existing cleanup loop. Existing installations must replace the old worker services when deploying the new configuration.

Inter and JetBrains Mono are bundled locally through Fontsource. Browser map services are configurable with the public build-time variables `VITE_MAP_TILE_URL` (for example `/maps/tiles/{z}/{x}/{y}.png`) and `VITE_GEOCODER_BASE` (for example `/maps/geocoder`). Overrides must be same-origin paths, backed by an explicitly configured reverse proxy or equivalent service. Backend routing continues to use `VALHALLA_ROUTE_URL`. Public map service defaults remain for compatibility; local map datasets, services and proxy routes have not yet been provisioned.

Alembic revision `8f14c26b9e30` moves all 19 application tables into nine PostgreSQL domain schemas, preserving existing IDs and foreign keys. ORM mappings, runtime grants, the logbook trigger, readiness checks and backup tooling follow the new layout. SQLite retains its flat schema. The Alembic revision marker remains in public. Stop API and workers before upgrading; PostgreSQL table moves require exclusive locks. New migrations must explicitly grant runtime access to new objects while preserving insert-only audit access.

The global repository-aggregating UnitOfWork has been removed. Synchronous request transaction dependencies now live in shared database infrastructure, with compatibility exports retained for existing external callers. Business modules cannot import the legacy transaction facades.

All nine HTTP domains now use native asynchronous database persistence with request-scoped AsyncSession instances. WebSocket authorization uses short-lived asynchronous sessions. Application-level SQLAlchemy run_sync bridges have been eliminated. Blocking password hashing, routing, SMTP and Redis operations are offloaded from the event loop. Synchronous maintenance workers, operator commands and temporary compatibility implementations remain supported. Review combined connection-pool limits before deployment.

All cross-domain ORM relationships have been removed. Frontend HTTP server-state migration to account-scoped TanStack Query is implemented and passes static validation. Alembic revisions 2c7a61e94b35 through c8e42b719d60 introduce immutable stable UUID identities, 21 account UUID references and two check-in UUID references. Revision d7b93e1a6240 retires automatic UUID synchronization in favor of explicit application writes and validation-only guards. Revision f2a84c619e73 completes database ownership validation for all 23 UUID references and prevents changes to legacy account and check-in identities while permitting no-op locking updates. Existing integer identifiers and foreign keys remain in place. Focused SQLite migration tests and PostgreSQL offline SQL-generation tests pass, together with targeted application regressions against migration-installed validation guards.

Account containment and expired-record retention now coordinate domain-owned public lifecycle operations within caller-owned transactions. Account deactivation, credential revocation, guardian trust removal, location permission revocation, meetup deletion and revision invalidation preserve their existing transaction boundaries.

Backend environment access is centralized in app/config.py. Structured application logging provides UTC timestamps, request correlation and credential redaction. Mail delivery dependencies use the existing CodeMailer Protocol. Administrator MFA enrollment and rotation use domain-owned persistence contracts, preserving account identity locks and transactional session revocation. Focused configuration, logging, MFA and email-delivery regressions pass.

Session, guardian and challenge authorization adapters expose typed snapshots or authorization decisions instead of foreign ORM instances. Atomic cross-schema statements remain deliberately intact. The read-only UUID integrity audit checks all 23 references. Optional self-hosted map integration is documented in MAP_SERVICES.md; persistence release gates are documented in PERSISTENCE_CUTOVER.md.

### Application reliability and contract refinement

The friendship lifecycle now includes outgoing request cancellation and accepted friendship removal. Removal revokes bilateral location and meetup permissions and advances sharing revisions within the caller-owned transaction. Session and guardian authorization snapshots are defined in domain-owned contracts, while atomic cross-schema authorization statements remain intact. Async account snapshot lookups select only the required fields instead of materializing account ORM instances.

Email queue submission and delivery encryption now reside in shared mail infrastructure. The email worker consumes authentication-owned delivery operations through the public interface. Business modules and shared infrastructure are prohibited from importing worker entrypoints. Existing encrypted job formats, queue limits, leases and transactional challenge delivery are preserved by the refactoring; runtime delivery verification remains outstanding.

Frontend source changes improve map search cancellation, navigation-state preservation, GPS plausibility filtering, recording limits, IndexedDB draft recovery, account-scoped browser locking, ride save and discard handling, profile editing, session failure recovery and keyboard-accessible navigation. Browsers without Web Locks retain limited IndexedDB conflict protection.

Direct backend and frontend import boundary checks passed during this refinement. The latest frontend typecheck reported two missing generated friendship endpoint contracts. OpenAPI regeneration is blocked by the development Python environment missing greenlet, although sqlalchemy[asyncio] is already declared. These application changes still require runtime verification; the earlier verified milestones must not be interpreted as acceptance of the new changes.

The French skatepark import and name enrichment utilities now use shared database infrastructure and schema-qualified PostgreSQL table locks. The landmark SQLite importer uses domain-owned contracts, SQLite schema translation and the supported persistence migration revision. Existing transaction-facade test imports have been migrated. A static audit of 359 Python source files identified scripts/seed.py as the sole remaining direct consumer of retired infrastructure imports. This historical demo utility requires redesign and must not be used with the current persistence model. The unused legacy CRUD implementation and synchronous location request repository have been retired following static consumer review. The synchronous friendship repository retains only the lookup and locking operations required by its public contracts, with stable UUID verification aligned with asynchronous lookup. Remaining infrastructure compatibility facades require final consumer review. Runtime verification of these changes remains outstanding.

The subsequent source refinement consolidates ride distance calculations and frontend recording limits, protects persisted ride durations against integer overflow, adds browser recording clock consistency checks, preserves recoverable drafts across backward clock changes, and normalizes compatible legacy GPS timestamps before upload. Friendship cancellation and removal routes have been reviewed against generated frontend contracts and all three native request policies. Redis-backed authentication limits now participate in application readiness. Process-local location authorization generations and serialized socket sends reduce stale location delivery after revocation. These changes do not establish distributed revocation guarantees. Fifteen backend and twelve frontend regression cases have been added but not executed. Native compilation, frontend typechecking and runtime acceptance remain outstanding.

Remaining architectural migrations: final UUID-only persistence cutover, cross-schema foreign key and validation-guard retirement with equivalent account and check-in lifecycle guarantees, removal of cross-domain authorization SQL with equivalent consistency guarantees, complete public contracts, transactional outbox and other infrastructure ports where required, compatibility facade removal, and deployment of self-hosted map services. Live PostgreSQL migration, concurrency, connection allocation, browser behavior and worker runtime verification remain outstanding. Do not remove deletion constraints solely on the basis of passing SQLite tests.
