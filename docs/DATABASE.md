# Database Infrastructure & Schema — TOMATO LIVE

## Entity Relationship Diagram

```mermaid
erDiagram
  actors ||--o| restaurants : owns
  actors ||--o| riders : owns
  actors ||--o{ orders : places
  restaurants ||--o{ menu_items : serves
  restaurants ||--o{ orders : receives
  riders ||--o{ rider_capacity_slots : has
  riders ||--o| rider_locations : reports
  orders ||--o{ order_items : contains
  orders ||--o{ idempotency_records : tracks
  orders ||--o{ payment_events : records
  orders ||--o{ dispatch_jobs : schedules
  orders ||--o{ rider_offers : dispatches
  rider_capacity_slots ||--o{ rider_offers : reserves
  orders ||--o{ order_events : logs
```

## Core Tables & Constraints

- **`actors`**: `CUSTOMER`, `RESTAURANT`, `RIDER`, `ADMIN` roles with unique email.
- **`restaurants` & `menu_items`**: PostGIS `GEOGRAPHY(Point, 4326)` with GiST index; `menu_items` has `price_minor >= 0` and `UNIQUE (restaurant_id, sku)`.
- **`riders` & `rider_capacity_slots`**: Fixed capacity slots (`UNIQUE (rider_id, slot_number)` and `UNIQUE (rider_id, id)` for composite FK).
- **`rider_locations`**: One row per rider, `GEOGRAPHY(Point, 4326)` GiST index + `received_at` B-tree index. Riders with `received_at <= now() - interval '60 seconds'` are treated as offline at query time without a cleanup cron.
- **`orders` & `order_items`**: Integer minor units (`total_minor`, `unit_price_minor`), separate `status` and `payment_status`, and immutable item price/name snapshots.
- **`idempotency_records`**: `UNIQUE (customer_id, idempotency_key)` for safe concurrent order creation.
- **`payment_events`**: `UNIQUE (provider_event_id)` + partial unique index `uq_payment_events_order_succeeded` on `(order_id)` where `event_type = 'payment.succeeded' AND status = 'PROCESSED'`.
- **`dispatch_jobs`**: Partial index `idx_dispatch_jobs_runnable` on `(run_at)` where `status = 'PENDING'`.
- **`rider_offers`**: Composite FK `(rider_id, slot_id)` and three partial unique indexes:
  1. `uq_rider_offers_live_order`: `(order_id) WHERE status IN ('PENDING', 'ACCEPTED')`
  2. `uq_rider_offers_live_slot`: `(rider_id, slot_id) WHERE status IN ('PENDING', 'ACCEPTED')`
  3. `uq_rider_offers_accepted_order`: `(order_id) WHERE accepted_at IS NOT NULL`
- **`order_events`**: Append-only history with `UNIQUE (order_id, order_version)`.
- **Delay Classification**: Deferred to Phase 5 (M7 AI Support) so the taxonomy and evidence schema align with the read-only support tool calls.

## Connection Pooling & Transactions

- `src/db/pool.ts`: Lazy singleton `pg.Pool` (`DB_POOL_MAX`, `DB_CONNECTION_TIMEOUT_MS`, `DB_IDLE_TIMEOUT_MS`, optional TLS with `rejectUnauthorized: true`).
- `src/db/transaction.ts`: `withTransaction(pool, fn)` checks out a single `PoolClient`, executes `BEGIN` / `COMMIT` / `ROLLBACK`, and always calls `client.release()` in `finally`.

## Local Setup & Migration Commands

```bash
npm run db:up        # Start PostgreSQL + PostGIS (dev & test containers)
npm run db:migrate   # Apply pending SQL migrations
npm run db:status    # Show applied and pending migrations
npm run db:rollback  # Roll back the latest migration
npm run db:down      # Stop containers (preserves named volumes)
```
