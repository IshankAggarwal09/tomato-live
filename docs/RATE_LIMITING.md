# Per-actor rate limits

The app uses a fixed window in PostgreSQL. Each request passing through the limiter is keyed by the authenticated actor and a route policy. All app instances share the counters. A second actor has an independent quota.

| Route                   | Maximum                       | Window in seconds                        |
| ----------------------- | ----------------------------- | ---------------------------------------- |
| `GET /api/auth/me`      | `RATE_LIMIT_PROFILE_MAX`      | `RATE_LIMIT_PROFILE_WINDOW_SECONDS`      |
| `POST /api/orders`      | `RATE_LIMIT_ORDER_CREATE_MAX` | `RATE_LIMIT_ORDER_CREATE_WINDOW_SECONDS` |
| `POST /api/support/ask` | `RATE_LIMIT_SUPPORT_MAX`      | `RATE_LIMIT_SUPPORT_WINDOW_SECONDS`      |

See `RATE_LIMIT_ENABLED` and the validated configuration for defaults. The limits described here do not apply to rider location writes or the order tracking stream.

## Storage and contention

Migration 004 defines `rate_limit_buckets`. The primary key is `(actor_id, policy)`. The upsert uses `ON CONFLICT (actor_id, policy)`. The window begins at `window_started_at`. Requests in the same window update one row atomically. A subsequent window reuses that row. Storage grows with distinct actor and policy pairs, including new evaluation actors. A separate record is not created for each time window.

A fixed window limits coordination overhead but can allow closely spaced bursts across a window boundary. Very active actors can contend on their own rows. Every protected request has database overhead.

## Verification

The integration suite tests concurrent requests against one quota. `npm run smoke:prod -- --with-rate-limit` creates evaluation actors and checks that one actor receives HTTP 429 with `RATE_LIMIT_EXCEEDED` after exhausting the configured quota, while a separate actor can still use its own quota. A previously reported deployment allowed ten profile requests in that smoke flow before returning 429. Use current environment settings when interpreting results.
