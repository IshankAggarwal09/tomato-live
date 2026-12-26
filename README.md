# Tomato Live

A food delivery backend that assigns ready orders to nearby riders and streams progress to customers. The API runs on Express 5 and Node.js 24 with TypeScript. PostgreSQL and PostGIS store orders, rider positions and dispatch reservations.

[Live API](https://tomato-live-ishank.vercel.app/) · [Interactive docs](https://tomato-live-ishank.vercel.app/docs) · [OpenAPI JSON](https://tomato-live-ishank.vercel.app/openapi.json) · [Architecture](ARCHITECTURE.md) · [AI usage](docs/AI_USAGE.md)

## Try the API

Health and database readiness are available without signing in.

```sh
BASE=https://tomato-live-ishank.vercel.app
curl -fsS "$BASE/healthz"
curl -fsS "$BASE/readyz"
```

### Test logins

The evaluation deployment issues temporary bearer tokens. This command creates two riders, a restaurant and two customers. Keep its output private. Run it once and reuse the actors for the entire flow. For a local run, set `BASE=http://localhost:3000` after setup.

```sh
ACTORS=$(curl -fsS "$BASE/api/eval/actors" -H 'Content-Type: application/json' \
  --data '{"riders":2,"restaurants":1,"customers":2,"near":{"lat":28.55,"lng":77.25},"rider_capacity":2}')
actor_field() {
  printf %s "$ACTORS" | node -e 'const data=JSON.parse(require("node:fs").readFileSync(0,"utf8")); process.stdout.write(data[process.argv[1]][0][process.argv[2]])' "$1" "$2"
}
CUSTOMER=$(actor_field customers token)
RESTAURANT_ID=$(actor_field restaurants id)
curl -fsS "$BASE/api/auth/me" -H "Authorization: Bearer $CUSTOMER"
curl -fsS "$BASE/api/restaurants/$RESTAURANT_ID/menu" -H "Authorization: Bearer $CUSTOMER"
```

For Swagger UI, use **Authorize** with the appropriate token. Use the rider or restaurant ID returned by the evaluation endpoint for resource paths. For a local admin token, use `npm run admin:create` against the local development database. There is no shared admin login.

## Run locally

Use Node.js 24, npm, Docker Desktop with Compose, and the checked-in lockfile.

```sh
npm ci
cp -n .env.example .env
```

Edit the local copy of [the environment template](.env.example). Use a random `JWT_SECRET` of at least 32 characters and a separate local `PAYMENT_WEBHOOK_SECRET`. Set `ENABLE_EVAL=true` for test actors. Generate each local secret separately, for example with `openssl rand -hex 32`. The optional Groq integration uses `AI_SUPPORT_ENABLED` and `GROQ_API_KEY`. The fallback works without an API key.

Match `DATABASE_URL` and `DIRECT_DATABASE_URL` to the development service and `TEST_DATABASE_URL` to the separate test service. Check the Compose port mappings if another database is running. The original development machine used 5434 and 5435 as overrides. Never point tests or the simulator at Neon.

```sh
npm run db:up
docker compose ps
npm run db:migrate
npm run db:status
npm run dev
```

Wait for the database to be healthy before migrating. In a second terminal at the repository root run `npm run worker:dev`. The worker must be running for local READY orders to receive offers. Open [local Swagger UI](http://localhost:3000/docs).

## One order from checkout to delivery

1. **Create.** As the customer, use `POST /api/orders` with an `Idempotency-Key` and a menu item from the selected restaurant. Example body below. Use the returned `id`, `status` and server-computed `total`. Repeating the same key and payload for that customer returns the original order. Reusing the key with different content returns 409.
2. **Pay.** Send a signed `POST /api/payments/webhook` as the mock provider. The body contains a unique `id`, `type: "payment.succeeded"` and `data` with `order_id` and `amount` equal to the order total. The header is `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>`. Sign the timestamp, a dot and the exact raw JSON bytes with the configured webhook secret. A successful payment allows restaurant acceptance.
3. **Prepare.** The owning restaurant posts `{"status":"ACCEPTED"}`, then `{"status":"READY"}` to `POST /api/orders/:id/status`. READY queues dispatch. The order stays READY when a rider accepts.
4. **Assign.** Riders send `{"lat":28.55,"lng":77.25}` to `POST /api/riders/:id/location` every five seconds. Read `GET /api/riders/:id/offers` and match `order_id`. The offered rider calls `POST /api/riders/:id/offers/:offerId/accept` before 30 seconds. A late acceptance returns 409. The rider can inspect `GET /api/riders/:id/route`.
5. **Deliver.** The assigned rider posts `PICKED_UP`, then `DELIVERED`, to the order status endpoint. Read `GET /api/orders/:id` as the customer to verify. A customer can cancel while PLACED. The restaurant or an admin can cancel while PLACED or ACCEPTED.

```json
{
  "restaurant_id": "<restaurant UUID>",
  "items": [{ "menu_item_id": "<menu item UUID>", "quantity": 1 }],
  "delivery_location": { "lat": 28.56, "lng": 77.26 }
}
```

### Live tracking and support

Use the customer's bearer token. Keep the tracking terminal open and send status changes and rider pings from a separate client. To reconnect add a `Last-Event-ID` header with the last SSE ID received. Missed durable lifecycle events are replayed. A new snapshot supplies the current position.

```sh
ORDER_ID='<order UUID>'
curl -N "$BASE/api/orders/$ORDER_ID/track" -H "Authorization: Bearer $CUSTOMER"
```

```sh
curl -fsS "$BASE/api/support/ask" -H "Authorization: Bearer $CUSTOMER" \
  -H 'Content-Type: application/json' \
  --data "{\"order_id\":\"$ORDER_ID\",\"question\":\"Why is my order late?\"}"
```

Support also answers “Where is my order?” Groq selects among `get_order_status`, `get_rider_tracking`, `get_order_timeline` and `classify_delay_reason`. The server checks ownership, executes the tools and renders the answer from order data. If Groq is unavailable a deterministic selector uses the same tools. Admin responses can include evidence for the delay classification.

Errors use `{ "error": { "code", "message", "request_id", "details" } }` as the field layout. Use the request ID when reviewing logs.

## Feature status

| Area       | Implementation and evidence                                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1, M2, M6 | JWT role and ownership checks, idempotent creation, legal transitions and signed payments. Integration tests cover concurrent retries and webhook replay.                                                                 |
| M3, M4     | Latest location per rider, 60-second offline cutoff, queued dispatch, capacity reservations and 30-second offer expiry. Race tests and live reassignment smoke checks were reported.                                      |
| M5, M7     | Authenticated SSE, route-aware ETA and grounded support. Live smoke runs covered five pings, replay and both support questions.                                                                                           |
| G1, G2     | Parallel PostgreSQL integration tests and a local simulator using authenticated HTTP, moving riders and the dispatch worker.                                                                                              |
| Bonuses    | [Two-order batching](docs/BATCHING.md), [surge-aware search](docs/SURGE.md) and [per-actor rate limiting](docs/RATE_LIMITING.md). Admin pressure is available at `GET /api/admin/dispatch/pressure?restaurant_id=<uuid>`. |

## Verification and performance

```sh
npm run check
npm run test:integration
npm run build
npm run simulate:baseline
npm run simulate -- --orders=300 --riders=100 --duration=120 --offer-poll-ms=1000
npm run simulate:batching
npm run simulate:surge
npm run benchmark:tracking
```

Run these sequentially with the isolated local test database. The simulator starts its own API and worker. [Simulator guide](docs/SIMULATOR.md) · [Measurement notes](docs/PERFORMANCE.md)

In recorded **local** run `a5368714`, 100 moving riders served 300 orders submitted over 120 seconds. 241 orders were delivered within the window and 59 during the drain. All 300 finished in 149.147 seconds. First-offer p95 was 272 ms and rider acceptance p95 from READY was 1,124 ms. The audit found zero double assignments, slot overlaps or capacity violations. This is a simulator result. Sustained operation at the design target of 50,000 orders a day remains unmeasured.

## Deployment

Vercel serves the API, queue consumer and scheduled recovery function in Singapore. Neon provides PostgreSQL with PostGIS. Use a pooled connection for the API and a direct connection for controlled migrations. See [deployment notes](docs/DEPLOYMENT.md) and [security checks](docs/SECURITY.md). The read-only production smoke command is `npm run smoke:prod`. Additional smoke flags may create live fixtures. Automatic recovery is configured every 15 minutes. Its independent scheduled invocation still needs log evidence.
