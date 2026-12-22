# Deployment Guide — TOMATO LIVE

## Target Architecture (Free Tier)

- **API Hosting:** Vercel Hobby (`sin1` — Singapore, configured in `vercel.json`)
- **Database:** Neon Free PostgreSQL + PostGIS (`ap-southeast-1` — Singapore)
- **Entry Point:** `api/index.ts` (exports `createApp(env)` without `app.listen()`)

## Vercel Import Settings

- **Framework Preset:** Other
- **Root Directory:** `.`
- **Build Command:** `npm run build`
- **Install Command:** `npm ci`
- **Output Directory:** `public`
- **Node.js Runtime:** 24.x
- **Function Region:** `sin1` (Singapore)

## Required Production Environment Variables

| Variable                   | Description                                                           |
| -------------------------- | --------------------------------------------------------------------- |
| `NODE_ENV`                 | `production`                                                          |
| `DATABASE_URL`             | Neon **pooled** connection string (`-pooler` host, `sslmode=require`) |
| `DB_SSL`                   | `true`                                                                |
| `DB_POOL_MAX`              | `5` (keep small for serverless)                                       |
| `DB_CONNECTION_TIMEOUT_MS` | `5000`                                                                |
| `DB_IDLE_TIMEOUT_MS`       | `30000`                                                               |
| `JWT_SECRET`               | Cryptographically random secret (>= 32 chars)                         |
| `JWT_ISSUER`               | `tomato-live`                                                         |
| `JWT_AUDIENCE`             | `tomato-live-api`                                                     |
| `JWT_EXPIRES_IN`           | `2h`                                                                  |
| `ENABLE_EVAL`              | `false` (set `true` only on evaluation deployment)                    |
| `CORS_ORIGIN`              | Allowed origin(s)                                                     |

> **Note:** `DIRECT_DATABASE_URL` is **not** required in the Vercel serverless runtime; it is only used locally in `.env.neon.local` for running migrations.

## Safe Remote Migration Workflow

1. Fill in `DIRECT_DATABASE_URL` (Neon **direct**, non-pooler URL) in `.env.neon.local` (gitignored).
2. Check status: `npm run db:remote:status`
3. Apply migrations: `npm run db:remote:migrate`

## Verification After Deploy

- `GET /healthz` → `200 { "status": "ok" }`
- `GET /readyz` → `200 { "status": "ok" }`
- `GET /docs/` → Swagger UI loads cleanly
- `GET /openapi.json` → OpenAPI 3.0.3 JSON

## Queue & SSE Feasibility Notes

- **Vercel Queues (Planned Phase 4+):** Dispatch jobs will be published from the API to a durable queue and consumed by an independent worker function. Local development uses a PostgreSQL-backed worker. Not yet deployed or verified on Vercel.
- **SSE Live Tracking (Planned Phase 5+):** Vercel serverless functions support streaming HTTP responses (`text/event-stream`) with heartbeats and `Last-Event-ID` reconnection, subject to Hobby plan execution duration limits; clients reconnect automatically using `Last-Event-ID`.
