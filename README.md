# TOMATO LIVE

Real-time food delivery dispatch and live tracking backend.

## Current Implementation Status

**Phase 1 (Project Foundation)** is complete. Business modules (auth, orders, riders, dispatch, tracking, payments, AI support) are planned for subsequent phases.

## Technology Stack

- Node.js 24, TypeScript (strict), Express 5
- Zod, Pino, Helmet, CORS, Swagger UI (OpenAPI 3.0.3)
- Vitest, Supertest, ESLint, Prettier
- Planned: PostgreSQL + PostGIS (`pg`), Vercel Queues / PG-backed worker, SSE

## Local Setup

```bash
npm ci
cp .env.example .env
npm run dev
```

## Available Scripts

| Script                 | Description                                 |
| ---------------------- | ------------------------------------------- |
| `npm run dev`          | Start local dev server with `tsx watch`     |
| `npm run build`        | Compile TypeScript to `dist/`               |
| `npm start`            | Run compiled server (`dist/server.js`)      |
| `npm run lint`         | Run ESLint                                  |
| `npm run lint:fix`     | Run ESLint with auto-fix                    |
| `npm run format`       | Format files with Prettier                  |
| `npm run format:check` | Check formatting with Prettier              |
| `npm run typecheck`    | Run `tsc --noEmit`                          |
| `npm test`             | Run Vitest test suite                       |
| `npm run test:watch`   | Run Vitest in watch mode                    |
| `npm run check`        | Run lint, format:check, typecheck, and test |

## Implemented API Endpoints (Phase 1)

- `GET /` — Service metadata
- `GET /healthz` — Health check (`{ "status": "ok" }`)
- `GET /docs` — Swagger UI
- `GET /openapi.json` — OpenAPI 3.0.3 specification

## Feature Status Matrix

| Feature                            | Status  |
| ---------------------------------- | ------- |
| Phase 1: Project Foundation        | Done    |
| M1: Auth & Roles                   | Planned |
| M2: Order Management & Idempotency | Planned |
| M3: Rider Location Store (PostGIS) | Planned |
| M4: Asynchronous Dispatch Worker   | Planned |
| M5: Live Tracking (SSE)            | Planned |
| M6: Payment Webhook (HMAC-SHA256)  | Planned |
| M7: AI Support                     | Planned |

## AI Usage Log

See [docs/AI_USAGE.md](docs/AI_USAGE.md).
