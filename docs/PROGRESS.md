# Project Progress

## Day 3 Progress — 25 December 2026

- **M4 Asynchronous Dispatch Engine & Rider Offers:** Implemented `src/modules/dispatch/dispatch.service.ts` (`FOR UPDATE SKIP LOCKED`, `SAVEPOINT` contention handling, 30s offer expiry, untried-rider preference, bounded retry backoff), `src/workers/dispatchWorker.ts` (`worker:dev`, `worker:start`), `GET /api/riders/:id/offers`, and `POST /api/riders/:id/offers/:offerId/accept` (`clock_timestamp()`, `409 OFFER_EXPIRED` with committed expiration).
- **M4 Reliability & Production 30s Expiry:** Fixed generation-recovery in `dispatch.consumer.ts` (republishing `currentGeneration` on `OBSOLETE_GENERATION`), made `acceptRiderOffer` use a single `clock_timestamp()` CTE, added `handleDispatchQueueMessage` recovery test, and added `--with-expiry` to `scripts/smoke-production.mjs`.
- **M5 Real-Time Order Tracking & Dynamic ETA:** Implemented `src/modules/tracking/` (`eta.service.ts`, `tracking.repository.ts`, `tracking.routes.ts` for `GET /api/orders/:id/track` SSE), added `recoverOverdueDispatchJobs` in `dispatch.service.ts`, documented `/api/orders/{id}/track` in OpenAPI, added `tests/eta.test.ts` + `tests/integration/tracking.test.ts`, and added `--with-tracking` to `scripts/smoke-production.mjs`.
- **Tests:** 33 unit tests + 31 integration tests = **64 passing tests**.

## Day 2 Progress — 22 December 2026

- **Remote Migration Safety & Tooling:** Isolated `.env.neon.local` parsing in `src/db/migrateRemote.ts`, added strict `URL` validation (rejecting `-pooler`, `localhost`, `tomato_live_test`, insecure `sslmode`), made `db:status` read-only via `to_regclass`, added `.vercelignore`, `tsconfig.typecheck.json` (covering `api/index.ts`), and pinned `engines.node` to `24.x`.
- **Neon Cloud Database Verified:** Applied `001_init_schema`, `002_offer_lifecycle_constraints`, and `003_strict_offer_expiration` to Neon Free (`PostgreSQL 18.7`, `PostGIS 3.6`, `pgcrypto`, `15` tables, all 4 partial unique indexes, `ST_Distance` verified).
- **Production Deployment Verified (`https://tomato-live-ishank.vercel.app`):** Replaced `swagger-ui-express` with `swagger-ui-dist` + `scripts/copy-swagger-assets.mjs` (`public/swagger-assets/`), updated `vercel.json` rewrite to exclude `/swagger-assets/`, and verified all endpoints, Swagger CSS/JS content types, `/readyz`, `POST /api/eval/actors`, and `GET /api/auth/me` via `npm run smoke:prod -- --with-eval`.
- **M2 Orders & M6 Payment Webhooks:** Implemented `GET /api/restaurants/:id/menu`, `POST /api/orders` (with `pg_advisory_xact_lock` idempotency + canonical SHA-256 hash), `GET /api/orders/:id`, `POST /api/orders/:id/status` (state machine, cancellation, `READY` -> `dispatch_jobs`), and `POST /api/payments/webhook` (HMAC-SHA256 `rawBody` verification + replay protection).
- **M3 Rider Locations & OpenAPI:** Implemented `POST /api/riders/:id/location` (atomic `ON CONFLICT DO UPDATE WHERE rider_locations.received_at <= EXCLUDED.received_at` with `statement_timestamp()`), updated `findNearbyEligibleRiders` to check `actors.is_active`, completed OpenAPI `components.schemas` & `requestBody` definitions, refined `payments.service.ts` `23505` constraint mapping, and benchmarked 1,000 location pings across 100 riders (607ms, 1,647 req/s, P50=10ms, P95=15ms, P99=110ms, 100/100 rows, min_revision=11).
- **Tests:** 29 unit tests + 25 integration tests = **54 passing tests**.
- **Day 3 Handover:** Proceed to **M4 (Async Dispatch Worker, 30s Offer Expiration & Retry)**, followed by **M5 (SSE Live Tracking)** and **M7 (AI Support)**.

## Day 1 Completion Summary — 21 December 2026

**Status:** Phases 1, 2, 3, and Production Deployment Preparation are complete and verified.

### Completed Features

- **Phase 1 (Foundation):** Express 5 (`createApp` decoupled from `server.ts`), TypeScript strict (`NodeNext`), Zod env validation, Pino structured logging with header redaction, `X-Request-Id`, centralized error handling, Helmet + CORS, Swagger UI (`/docs`, `/openapi.json`), `/`, `/healthz`, ESLint, Prettier, Vitest, Supertest, GitHub Actions CI.
- **Phase 2 (Database & Data Model):** Docker Compose (`postgis/postgis:16-3.4` for dev `5434` and test `5435`), `pg.Pool` singleton, `withTransaction` (client release + discard on failed rollback), `/readyz`, SQL migrations `001`–`003`, PostGIS `findNearbyEligibleRiders`.
- **Phase 3 (M1 Auth & Eval):** `jose` HS256 JWTs, RBAC & ownership middleware (`authenticate`, `requireRoles`, `requireRiderOwnership`, `requireRestaurantOwnership`, `requireCustomerOwnership`), `GET /api/auth/me`, `POST /api/eval/actors` (bulk `UNNEST` in a single atomic transaction), `npm run admin:create`.
- **Deployment Prep:** `api/index.ts`, `vercel.json` (`sin1`), Neon SSL support, scoped Swagger CSP, `.env.neon.local` + `db:remote:status`/`db:remote:migrate`, `docs/DEPLOYMENT.md`.

### Database Guarantees

- `rider_offers`: `uq_rider_offers_live_order`, `uq_rider_offers_live_slot`, `uq_rider_offers_accepted_order`, strict `accepted_at < expires_at`, immutable `accepted_at` trigger.
- `dispatch_jobs`: `uq_dispatch_jobs_active_order` (`PENDING` / `RUNNING`).
- `idempotency_records`: `UNIQUE (customer_id, idempotency_key)`.
- `payment_events`: `UNIQUE (provider_event_id)` + `uq_payment_events_order_succeeded`.

### Test Results (21 December 2026)

- Unit tests (`npm test`): **17 passed** (3 files).
- Integration tests (`npm run test:integration`): **18 passed** (2 files, against `tomato_live_test` on port `5435`).
- Total: **35 passing tests**; `lint`, `format:check`, `typecheck`, and `build` all pass.

### Remaining Requirements & Known Risks

- **Pending:** M2 (Orders & Idempotency), M3 (Rider Location Ingestion), M4 (Async Dispatch Worker), M5 (SSE Live Tracking), M6 (Payment Webhook), M7 (AI Support).
- **Known Risks:** Hosted Vercel + Neon + Vercel Queues + SSE behavior has not yet been tested on a live Vercel deployment.

### Recommended Day 2 Starting Point

1. Run remote Neon migrations (`npm run db:remote:migrate`) and verify Vercel Hobby (`sin1`) deployment.
2. Implement **M2 (Order Management & Idempotency)** and **M6 (Payment Webhook)**.

---

## Day 3 — Final Completion Summary (25 December 2026)

### Completed Features

- **M4 Asynchronous Dispatch Engine**: Durable `dispatch_jobs` in PostgreSQL, `@vercel/queue` consumer (`api/dispatch-consumer.ts`), canonical lock ordering (`dispatch_jobs -> orders -> rider_offers -> rider_capacity_slots`), `FOR UPDATE SKIP LOCKED`, capacity slot reservations, partial unique indexes, strict 30s offer expiration (`accepted_at < expires_at`), automatic reassignment, atomic rider acceptance, and private 15-minute `@vercel/schedules` recovery (`api/dispatch-recovery.ts`).
- **M5 Real-Time SSE Order Tracking & Dynamic ETA**: Authenticated `GET /api/orders/:id/track`, `Last-Event-ID` historical replay with lifecycle status reconstruction, `drain`-aware backpressure (`sseWriter.ts`), midstream JWT expiration cleanup, 60s rider offline detection, and `calculateEta()` service.
- **Production Smoke & Local Benchmarks**: 5-ping + `Last-Event-ID` production SSE tracking smoke (`smoke:prod -- --with-tracking`), 30s expiry & reassignment smoke (`--with-expiry`), isolated geographic dispatch smoke (`--with-dispatch`), and 100-connection local SSE movement benchmark (`benchmark:tracking` with `2000ms` poll / `5000ms` ping, `500/500` matched deliveries, `0` missing/duplicate/incorrect).

### Known Limitations

- Autonomous 15-minute `@vercel/schedules` execution in production has not been observed yet.
- 50,000 daily orders and 300 orders in 120 seconds have not been load-tested yet.

### Day 4 Handover

1. **M7 AI Support**: Implement grounded tool-calling support assistant.
2. **Operational Delay Classification**: Classify kitchen prep vs rider pickup vs transit delays.
3. **Simulator**: 200 orders and 100 moving riders.
4. **Evaluation Load Test**: 300 orders in 120 seconds.
5. **Remaining Bonus Features & Scheduled Recovery Verification**.

## Day 4 and Day 5 handover

At the start of the final review, revision `64fff8b` included M1–M7, dispatch race tests, simulator profiles, fixed-window rate limits, two-order route planning, surge-aware search and authenticated pressure analytics. The last reported Day 4 local suite had 96 unit and 53 integration tests. The production smoke report covered actor creation, movement, payments, dispatch and expiry, SSE reconnect, Groq tool selection, rate limiting, batching and surge. These results were recorded before the final review.

Day 5 focuses on release evidence, smoke fixture recovery and user-facing documentation. Verify dependency advisories, history scan results and scheduled recovery separately. A successful deployment alone does not confirm an autonomous recovery invocation. Keep final verification results tied to the exact release revision.
