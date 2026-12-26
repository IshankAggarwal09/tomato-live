# AI Usage Log

## Day 4 (26 Dec 2026) — Bonus Feature 2A

- Used AI assistance to implement the pure two-order route planner (`src/modules/batching/`), PostGIS distance matrix query, per-rider advisory lock serialization in `dispatch.service.ts`, 20 unit tests, 6 PostgreSQL integration tests, and `docs/BATCHING.md`.
- All tests, typechecks, builds, and the 20-order local simulator were executed and verified locally.

## Phase 1 — Project Foundation

- **Work Performed:** Initialized `tomato-live` repository structure, TypeScript/ESLint/Prettier/Vitest configuration, Express 5 app factory, Zod env validation, Pino logging, `AppError` & centralized error handling, OpenAPI/Swagger UI, GitHub Actions CI, and Phase 1 tests.
- **Key Decisions:** Separated `createApp` from `server.ts` for testability and serverless compatibility; captured `req.rawBody` in `express.json` for future webhook HMAC verification.
- **Verification:** Ran `npm run check` (`lint`, `format:check`, `typecheck`, `test`), `npm run build`, and verified live HTTP responses on `/`, `/healthz`, `/openapi.json`, and `/docs/`.

## Phase 2 — Database Infrastructure and Data Model

- **Work Performed:** Added `compose.yaml` (`postgis/postgis:16-3.4`), extended `src/config/env.ts`, implemented `src/db/` (`pool.ts`, `query.ts`, `transaction.ts`, `health.ts`, `migrate.ts`, `queries/nearbyRiders.ts`), added `GET /readyz`, created `migrations/001_init_schema.{up,down}.sql`, added `tests/integration/database.test.ts`, updated CI, and wrote `docs/DATABASE.md`.
- **Verification:** `npm run check` (`lint`, `format:check`, `typecheck`, `test` — 13/13 unit tests) and `npm run build` passed. `npm run test:integration` was not executed locally because the Docker daemon was not running.

## Phase 3 — DB Correctness Fixes, M1 Auth & Eval Actors

- **Work Performed:** Added `migrations/002_offer_lifecycle_constraints.{up,down}.sql`, hardened `tests/integration/dbTestHelper.ts` & `database.test.ts` (Issues A–E), implemented `jose` HS256 JWTs, RBAC & ownership middleware (`src/modules/auth/`), bulk-UNNEST `POST /api/eval/actors` (`src/modules/eval/`), `npm run admin:create`, `GET /api/auth/me`, OpenAPI bearerAuth, and `tests/auth.test.ts` + `tests/integration/auth-eval.test.ts`.
- **Verification:** `npm run check` (16/16 unit tests), `npm run test:integration` (16/16 integration tests), and `npm run build` all passed.

## Phase 3 — Production Deployment Preparation

- **Work Performed:** Moved `signAccessToken` inside `withTransaction` in `eval.service.ts`, added rider/restaurant profile checks in `auth.middleware.ts`, added production env refinements in `env.ts`, added `api/index.ts` & `vercel.json` (`sin1`), scoped Swagger CSP to `/docs`, added `src/db/migrateRemote.ts` + `.env.neon.local`, and wrote `docs/DEPLOYMENT.md`.

## Day 2 — Neon Cloud Database & Remote Migration Safety (22 December 2026)

- **Work Performed:** Hardened `src/db/migrateRemote.ts` and `src/db/migrate.ts` (isolated `.env.neon.local` parsing, strict `URL` validation, read-only `status`), added `.vercelignore`, `tsconfig.typecheck.json`, and `tests/migrateRemote.test.ts` (7 tests).
- **Verification:** Ran `npm run check` (24/24 unit tests), `npm run test:integration` (18/18 integration tests), `npm run build`, and applied/verified migrations `001`–`003` on Neon (`PostgreSQL 18.7`, `PostGIS 3.6`).
- **Production Swagger Fix & Smoke Verification:** Replaced `swagger-ui-express` with `swagger-ui-dist` + `scripts/copy-swagger-assets.mjs`, added `scripts/smoke-production.mjs`, and verified `https://tomato-live-ishank.vercel.app` (`25` unit tests, `18` integration tests, all production endpoints + Swagger assets + `/api/eval/actors` + `/api/auth/me` passed).
- **M2 Orders & M6 Payment Webhooks:** Fixed CI `pretest` Swagger asset generation (`b3597e2`), implemented `restaurants`, `orders` (idempotency + state machine + `dispatch_jobs` enqueue), and `payments` (HMAC-SHA256 `rawBody` webhook + replay protection). Verified `29` unit tests + `21` integration tests = `50` passing tests.
- **M3 Rider Locations & OpenAPI:** Completed OpenAPI `requestBody` schemas, refined `payments.service.ts` `23505` constraint mapping, implemented `POST /api/riders/:id/location`, updated `findNearbyEligibleRiders` (`actors.is_active`), added `tests/integration/riders.test.ts` and `scripts/benchmark-locations.mjs` (1,000 pings / 712ms), and extended `scripts/smoke-production.mjs` (`--with-location`, `--with-order`). Verified `29` unit + `24` integration = `53` passing tests.

## Day 3 — M4 Asynchronous Dispatch Engine & Rider Offers (25 December 2026)

- **Work Performed:** Implemented `src/modules/dispatch/dispatch.service.ts`, `src/workers/dispatchWorker.ts`, `src/modules/riders/offers.service.ts`, `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`, updated `nearbyRiders.ts` (`excludeOrderId`), connected OpenAPI schemas, and added `tests/integration/dispatch.test.ts`.
- **Verification:** `npm run check` (29/29 unit), `npm run test:integration` (28/28 integration = 57 total), and `npm run build` all passed.
- **M4 Reliability Audit & 30s Expiry Smoke:** Fixed generation recovery on `OBSOLETE_GENERATION` in `dispatch.consumer.ts`, made `acceptRiderOffer` atomic with a single `clock_timestamp()` CTE, added `--with-expiry` to `scripts/smoke-production.mjs`, and verified `29` unit + `30` integration = `59` passing tests.

- **25 December 2026 (Day 3 Final)**: Completed M4 dispatch recovery (`@vercel/schedules`), M5 SSE tracking (`Last-Event-ID` historical replay, `drain` backpressure, JWT expiry), 5-ping production tracking smoke, and 100-connection movement benchmark (`500/500` matched deliveries, `85` total passing tests).

## Day 4 and Day 5

ChatGPT helped plan the support tools, simulator checks, bonus features and review steps. Antigravity assisted with implementation and testing for Groq selection, delay classification, simulator timing, rate limiting, batching and surge. Simulator accounting was revised after the original logic counted completed offers as expired. A separate timing change decoupled rider polling from GPS updates.

The IDE handover on Day 5 reviewed the repository and identified outdated documentation. Its security review stopped before producing a complete report. ChatGPT then prepared a local audit utility, proposed smoke fixture cleanup with mocked regression checks, and drafted the release documentation. Tool output is reviewed separately from actual deployment evidence.

The runtime AI provider is Groq. It selects allowed read-only support tools. Application code checks access, binds calls to the requested order and constructs the answer from database results. A deterministic fallback is available when selection fails. The development assistants do not participate in customer requests.

The first proposed smoke cleanup conflicted with existing local changes. The release check retains the IDE edits and runs their tests in an isolated copy. ChatGPT helped prepare the verification script and the documentation. No generated test output is treated as evidence of a live deployment.
