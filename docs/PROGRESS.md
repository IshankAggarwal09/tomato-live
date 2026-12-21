# Project Progress

## Current Development Phase

**Phase 1: Project Foundation** — Completed.

## Completed Tasks

- Initialized Git (`main`), `package.json` (`tomato-live`, ESM, Node 24), TypeScript (`strict`, `NodeNext`).
- Configured Zod environment validation (`src/config/env.ts`) and `.env.example`.
- Configured Pino structured logging with header redaction (`src/lib/logger.ts`).
- Implemented `AppError` hierarchy (`src/lib/errors.ts`), `requestIdMiddleware`, `notFoundHandler`, and `errorHandler`.
- Configured Helmet, CORS, and `express.json` with `rawBody` capture for future webhook verification.
- Implemented `GET /`, `GET /healthz`, `GET /openapi.json`, and `GET /docs` (Swagger UI).
- Separated `createApp()` (`src/app.ts`) from local server startup & graceful shutdown (`src/server.ts`).
- Configured ESLint, Prettier, Vitest, Supertest, and GitHub Actions CI (`.github/workflows/ci.yml`).
- Created project documentation (`AGENTS.md`, `README.md`, `ARCHITECTURE.md`, `docs/*`).

## Pending Tasks

- Phase 2: Docker Compose + PostgreSQL/PostGIS + migrations + M1 (Auth & Roles) + Eval actors.
- Phase 3: M2 (Order Management & Idempotency) + M6 (Payment Webhook).
- Phase 4: M3 (Rider Location Store) + M4 (Async Dispatch Worker).
- Phase 5: M5 (SSE Live Tracking) + M7 (AI Support).

## Known Issues

None.

## Technical Decisions

- Used `NodeNext` module resolution with `.js` import extensions for native Node 24 ESM compatibility.
- Captured `req.rawBody` in `express.json({ verify })` so future HMAC-SHA256 webhook verification works without re-reading the stream.

## Recommended Next Task

**Phase 2:** Set up Docker Compose with PostgreSQL + PostGIS, version-controlled SQL migrations, `pg` connection pool, M1 (JWT Authentication & RBAC), and `POST /api/eval/actors`.
