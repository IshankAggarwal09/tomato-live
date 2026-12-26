# Distributed PostgreSQL Rate Limiting

## Architecture

- Backed by PostgreSQL table `rate_limit_buckets` (`migrations/004_rate_limit_buckets.up.sql`).
- Atomic fixed-window counter via `INSERT ... ON CONFLICT (bucket_key, window_start) DO UPDATE SET request_count = rate_limit_buckets.request_count + 1 RETURNING request_count`.
- Middleware: `rateLimitByActor` in `src/modules/rateLimit/rateLimit.middleware.ts`, applied after `authenticate` / `requireRoles` so quotas are isolated per authenticated actor.

## Endpoint Policies

- `GET /api/auth/me`: `10` requests per `60` seconds (`RATE_LIMIT_PROFILE_MAX` / `RATE_LIMIT_PROFILE_WINDOW_SECONDS`).
- `POST /api/support/ask`: `10` requests per `60` seconds (`RATE_LIMIT_SUPPORT_MAX` / `RATE_LIMIT_SUPPORT_WINDOW_SECONDS`).
- `POST /api/orders`: `600` requests per `60` seconds (`RATE_LIMIT_ORDER_CREATE_MAX` / `RATE_LIMIT_ORDER_CREATE_WINDOW_SECONDS`).

## Response Headers & Errors

- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` on all responses.
- `Retry-After` and HTTP `429 RATE_LIMIT_EXCEEDED` when quota is exceeded.
- HTTP `503 SERVICE_UNAVAILABLE` if the rate-limit store is unreachable.

## Verification

- Unit tests (`tests/rate-limit.test.ts`): 2 tests.
- Integration tests (`tests/integration/rate-limit.test.ts`): 2 tests, including 100 concurrent requests enforcing exact quota of 10 with 90 HTTP 429s.
- Production smoke (`npm run smoke:prod -- --with-rate-limit`): verified 10x `200` -> `429 RATE_LIMIT_EXCEEDED`, while Actor B receives `200`.
