# AGENTS.md — TOMATO LIVE

> **Read `docs/PROGRESS.md` before starting any work.**

## Project Objective

**TOMATO LIVE** is a real-time food delivery dispatch and tracking backend built to handle ~50,000 orders/day in a single city, guaranteeing:

- Nearest available rider offered within seconds when food is ready
- Zero duplicate order assignments
- Zero rider capacity violations
- Live rider locations and dynamic ETAs via SSE

## Technology Stack

- **Runtime:** Node.js 24 (ESM, `"type": "module"`)
- **Language:** TypeScript (strict mode, `NodeNext`)
- **Web Framework:** Express.js 5
- **Database (Planned Phase 2+):** PostgreSQL + PostGIS via `pg` + version-controlled SQL migrations
- **Validation:** Zod
- **Logging:** Pino + `pino-http`
- **API Docs:** Swagger UI + OpenAPI 3.0.3
- **Testing:** Vitest + Supertest
- **Tooling:** ESLint, Prettier, GitHub Actions

## Coding Conventions

- Modular monolith organized by feature (`auth`, `eval`, `orders`, `restaurants`, `riders`, `dispatch`, `payments`, `tracking`, `support`, `admin`).
- Keep HTTP controllers thin; business logic belongs in services; database operations belong in repositories.
- Avoid `any`; use strict TypeScript types.
- Separate Express app factory (`src/app.ts`) from local HTTP listener (`src/server.ts`) so tests and serverless adapters can import `createApp()` directly.

## Important Invariants

- **Concurrency:** Use database transactions, row-level locks (`FOR UPDATE SKIP LOCKED`), and unique constraints—never in-memory locks or process-local state.
- **Dispatch:** Must never execute inside the HTTP request; use a durable queue + independent worker.
- **Raw Body:** `express.json` must preserve `req.rawBody` for HMAC-SHA256 payment webhook verification.
- **Error Format:** Every error response must return `{ error: { code, message, request_id, details } }`.

## Security Requirements

- Never hardcode secrets; validate all env vars with Zod.
- Never log authorization headers, cookies, webhook signatures, or stack traces in production.
- Helmet security headers + environment-configured CORS.

## Testing Expectations

- Every phase must pass `npm run check` (`lint`, `format:check`, `typecheck`, `test`) and `npm run build`.
- Never invent test results or claim something works without running it.
