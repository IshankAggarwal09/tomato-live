# Test Plan — TOMATO LIVE

## Phase 1 (Implemented)

- `tests/env.test.ts`: Zod env defaults, valid overrides, invalid `PORT` and `BODY_LIMIT`.
- `tests/app.test.ts`: `GET /`, `GET /healthz`, `GET /openapi.json`, `GET /docs/`, `X-Request-Id` generation/preservation, `404` unknown route, `400` malformed JSON, `413` oversized payload.

## Future Phases (Planned)

- **M1 (Auth):** JWT issuance/verification, RBAC per role, ownership checks.
- **M2 (Orders):** Legal state transitions, payment-before-accept rule, concurrent `Idempotency-Key` race tests.
- **M3 (Locations):** PostGIS geography indexing, 60s offline threshold.
- **M4 (Dispatch):** Concurrent worker & simultaneous rider accept race tests, capacity invariant, 30s offer timeout & retry.
- **M5 (Tracking):** Authenticated SSE stream, reconnection, dynamic ETA.
- **M6 (Webhook):** HMAC-SHA256 raw-body verification, timestamp/replay protection, idempotency.
- **M7 (AI Support):** Read-only tool calls, delay classification, no hallucinated data.
- **Simulator:** 200 orders and 100 moving riders load test.
