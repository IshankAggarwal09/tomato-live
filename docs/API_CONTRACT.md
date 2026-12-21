# API Contract — TOMATO LIVE

## Phase 1 Implemented Endpoints

- `GET /` — Service metadata (`name`, `version`, `status`, `docs`, `health`)
- `GET /healthz` — `{ "status": "ok" }`
- `GET /docs` — Swagger UI
- `GET /openapi.json` — OpenAPI 3.0.3 JSON

## Preserved Target Endpoints (Planned)

- `POST /api/orders`
- `POST /api/orders/:id/status`
- `POST /api/riders/:id/location`
- `POST /api/riders/:id/offers/:offerId/accept`
- `GET /api/orders/:id`
- `GET /api/orders/:id/track`
- `POST /api/eval/actors`
- `GET /api/riders/:id/offers`
- `POST /api/payments/webhook`
- `POST /api/support/ask`
- `GET /docs`

## Consistent Error Format

```json
{
  "error": {
    "code": "RESOURCE_NOT_FOUND",
    "message": "The requested resource was not found.",
    "request_id": "generated-request-id",
    "details": []
  }
}
```

## Exact Payload Contracts (Planned)

- **Order root fields:** `id`, `status`, `total`
- **`POST /api/eval/actors`:** Controlled via env var; accepts `{ riders, restaurants, customers, near: { lat, lng }, rider_capacity }` and returns `{ riders: [{ id, token, capacity }], restaurants: [{ id, token }], customers: [{ id, token }] }`.
- **`GET /api/riders/:id/offers`:** Returns `{ offers: [{ offer_id, order_id }] }`.
- **`POST /api/payments/webhook`:** Header `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>` signed over `<t>.<rawBody>`.
