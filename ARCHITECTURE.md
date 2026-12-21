# Architecture — TOMATO LIVE

> **Note:** Phase 1 implements only the HTTP application foundation (`src/app.ts`, `src/server.ts`, middleware, logging, error handling, OpenAPI). All database, queue, and domain modules below are **planned**.

## Proposed System Design

TOMATO LIVE is a **modular monolith** built with Express 5 and TypeScript, designed for Vercel Hobby (API) + Neon Free (PostgreSQL/PostGIS) + Vercel Queues (or a PostgreSQL-backed worker locally).

```mermaid
flowchart LR
  Client[Clients: Customer / Restaurant / Rider] --> API[Express 5 API]
  API --> PG[(PostgreSQL + PostGIS)]
  API --> Queue[Durable Queue: Vercel Queues / PG]
  Queue --> Worker[Dispatch Worker]
  Worker --> PG
  API --> SSE[SSE Live Tracking]
```

## Planned Database Entities

- `users` (id, role, credentials, metadata)
- `restaurants` (id, owner_id, location `GEOGRAPHY(Point, 4326)`)
- `riders` (id, user_id, capacity, active_orders_count, location `GEOGRAPHY(Point, 4326)`, last_ping_at)
- `orders` (id, customer_id, restaurant_id, rider_id, status, total, idempotency_key, payment_status)
- `dispatch_offers` (id, order_id, rider_id, status, expires_at)
- `payment_events` (id, event_id, order_id, amount, processed_at)

## Concurrency & Queue Strategy (Planned)

- **Order Creation:** `Idempotency-Key` stored with a unique constraint in PostgreSQL.
- **Dispatch:** Enqueued asynchronously when an order transitions to `READY`; never executed inside the HTTP request.
- **Rider Assignment:** `SELECT ... FOR UPDATE SKIP LOCKED` + atomic capacity check (`active_orders_count < capacity`) + unique partial index on active order assignment.
- **Deployment:** `createApp(env)` is decoupled from `server.listen()` so it can run both as a local Node server and as a Vercel serverless handler.
