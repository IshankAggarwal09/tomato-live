# Project Progress

## Current Development Phase

**Phase 3: M1 Authentication, RBAC & Evaluation Actor Creation** — Completed & Verified.

## Completed Tasks

- **Phase 1:** Express 5 foundation, Zod env, Pino logging, `AppError`, OpenAPI/Swagger UI, Vitest/Supertest, CI, docs.
- **Phase 2:**
  - Added `compose.yaml` with `postgis/postgis:16-3.4` (`db` and isolated `db-test` services, `arm64` compatible).
  - Extended Zod env validation (`DATABASE_URL`, `DIRECT_DATABASE_URL`, `TEST_DATABASE_URL`, `DB_POOL_MAX`, `DB_CONNECTION_TIMEOUT_MS`, `DB_IDLE_TIMEOUT_MS`, `DB_SSL`).
  - Implemented `src/db/pool.ts`, `src/db/query.ts`, `src/db/transaction.ts`, `src/db/health.ts`, and `src/db/migrate.ts`.
  - Added `GET /readyz` endpoint and OpenAPI documentation.
  - Created `migrations/001_init_schema.up.sql` & `.down.sql` with all core tables, PostGIS GiST indexes, and the 3 rider offer invariants.
  - Implemented `findNearbyEligibleRiders` PostGIS query (`src/db/queries/nearbyRiders.ts`).
  - Added `tests/integration/database.test.ts` and updated `.github/workflows/ci.yml` with a PostGIS service container.
  - Created `docs/DATABASE.md`.

## Pending Tasks

- Phase 3: M1 (JWT Authentication & RBAC) + `POST /api/eval/actors`.
- Phase 4: M2 (Order Management & Idempotency) + M6 (Payment Webhook).
- Phase 5: M3 (Rider Location Store) + M4 (Async Dispatch Worker).
- Phase 6: M5 (SSE Live Tracking) + M7 (AI Support).

## Known Issues

None.

## Recommended Next Task

Proceed to **Phase 4 (M2 Order Management, Idempotency & M6 Payment Webhook)**.
