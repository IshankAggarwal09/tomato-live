# Tomato Live architecture

A modular Express application serves HTTP and SSE. The dispatch engine runs separately so a customer or restaurant request never searches for riders. PostgreSQL holds durable business state. A Vercel Queue message tells the worker which piece of work to inspect.

```mermaid
flowchart TD
  C["Customer, restaurant or rider"] -->|HTTP or SSE| A["Express API"]
  P["Payment provider"] -->|Signed webhook| A
  A -->|Orders, pings and events| D[("PostgreSQL + PostGIS")]
  A -->|Dispatch notification| Q["tomato-dispatch queue"]
  Q --> W["Dispatch consumer"]
  W -->|Lock job and reserve slot| D
  W -->|Delayed retry| Q
  R["Scheduled recovery"] -->|Find overdue jobs| D
  R -->|Republish| Q
  A -->|Sanitized question| G["Groq tool selection"]
  G -->|Allowed tool names| A
```

Production enters through `api/index.ts`. The queue consumer and the recovery function have their own entry points. Local development uses `src/server.ts` and a separate `src/workers/dispatchWorker.ts` process that polls due database jobs. Both paths use the same dispatch decisions. The local worker is restricted to local development databases.

## Data model

```mermaid
erDiagram
  ACTORS ||--o| RIDERS : has
  ACTORS ||--o| RESTAURANTS : has
  ACTORS ||--o{ ORDERS : places
  ACTORS ||--o{ RATE_LIMIT_BUCKETS : uses
  RESTAURANTS ||--o{ MENU_ITEMS : lists
  RESTAURANTS ||--o{ ORDERS : prepares
  ORDERS ||--|{ ORDER_ITEMS : snapshots
  ORDERS ||--o{ IDEMPOTENCY_RECORDS : identifies
  ORDERS ||--o{ PAYMENT_EVENTS : records
  ORDERS ||--o{ ORDER_EVENTS : records
  ORDERS ||--o{ DISPATCH_JOBS : schedules
  ORDERS ||--o{ RIDER_OFFERS : receives
  RIDERS ||--o| RIDER_LOCATIONS : reports
  RIDERS ||--|{ RIDER_CAPACITY_SLOTS : owns
  RIDER_CAPACITY_SLOTS ||--o{ RIDER_OFFERS : reserves
```

The JWT subject is the actor ID. Authentication resolves the active actor and the rider or restaurant profile where needed. Price and name snapshots keep prior totals independent of later menu changes. An order's monotonically increasing event version defines the order of durable changes.

## Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED : paid and restaurant accepts
  ACCEPTED --> READY : restaurant finishes
  READY --> PICKED_UP : assigned rider collects
  PICKED_UP --> DELIVERED : assigned rider delivers
  PLACED --> CANCELLED : customer, restaurant or admin
  ACCEPTED --> CANCELLED : restaurant or admin
```

An offer's ACCEPTED state is distinct from an order's ACCEPTED state. Restaurant acceptance follows payment. Rider assignment occurs after READY and emits an assignment event without changing the order to PICKED_UP.

- **Create** — A transaction lock on the customer and idempotency key serializes concurrent attempts. A unique key and a canonical request hash distinguish a retry from conflicting content.
- **Pay** — The provider signs a timestamp and raw request bytes. The service checks timestamp tolerance, signature and amount, then locks the order. Provider event uniqueness and one successful payment per order limit replay.
- **Enqueue** — The READY transaction persists the dispatch job together with the order change. The subsequent queue publish can fail independently. An active-job constraint prevents duplicate active jobs. Recovery can republish overdue pending work. A schedule is configured every 15 minutes, so recovery after a lost notification can be slower than normal queue delivery.

## Dispatch, contention and timeout

```mermaid
sequenceDiagram
  participant A as API
  participant D as PostgreSQL
  participant Q as Queue
  participant W as Worker
  participant R as Rider
  A->>D: Commit READY and dispatch job
  A->>Q: Publish job ID and generation
  Q->>W: Deliver notification
  W->>D: Claim, recheck and reserve a slot
  W->>Q: Schedule next generation at expiry
  R->>A: Discover and accept offer
  A->>D: Lock rows and compare database clock
  alt Still pending before expiry
    D-->>A: Commit assignment and event
    A-->>R: Accepted
  else Deadline reached
    D-->>A: Expire pending offer and release slot
    A-->>R: Conflict
    Q->>W: Retry with another eligible rider
  end
```

1. The worker claims due jobs with `FOR UPDATE SKIP LOCKED`. It compares the message generation to the persisted job. Redelivery of a previous generation can recover a missing notification. An already completed job cannot create another assignment.
2. Base search uses a GiST-backed `ST_DWithin` filter around the restaurant. It checks active actors, online riders and available slots. Results are ordered by distance and rider ID. Keyset pagination continues beyond incompatible candidates. On retry the search prefers riders who have not already received that order.
3. When the normal search is exhausted, local demand and available capacity can expand the 5 km radius up to 7.5 km. The worker uses bounded retry delays, with slower backoff in empty areas. Surge changes search policy, never the capacity constraint.
4. The shared lock order is job, order, offer, then the per-rider transaction advisory lock and slot where needed. Under that lock the worker rechecks eligibility, radius and reservations. A savepoint permits recovery from a competing reservation. Batching checks the effect of pickup and drop-off sequences on both customers before reserving a second slot.
5. A pending offer consumes capacity immediately. The acceptance update uses one database clock value. Acceptance requires a pending offer, the correct rider and a time strictly earlier than expiry. Exactly at the deadline the offer is late, even if the queue notification has yet to arrive. Completion frees the slot for another order.

| Invariant                                         | Database enforcement                                                 |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| One active job per order                          | `uq_dispatch_jobs_active_order`                                      |
| One live offer per order                          | `uq_rider_offers_live_order`                                         |
| One live reservation per rider slot               | `uq_rider_offers_live_slot` and the composite rider/slot foreign key |
| One accepted assignment over the order's lifetime | `uq_rider_offers_accepted_order` and immutable acceptance time       |
| No acceptance at or after expiry                  | `chk_rider_offers_accepted_before_expires`                           |

## Locations, SSE and ETA

A ping upserts one geography point per rider. Database receive time and a revision counter order concurrent updates. An older statement cannot replace a newer position. A point exactly 60 seconds old is offline. At five-second intervals, 100 continuously active riders generate about 20 writes per second. The table retains the current location per rider, so a full GPS trail cannot be reconstructed.

An owning customer or admin is authorized before SSE headers are sent. A two-second poll reads a snapshot. Durable order changes are emitted by ascending version. On reconnect, `Last-Event-ID` identifies missed lifecycle events. Historical events omit current coordinates and ETA. A new snapshot supplies current movement. The writer waits for drain during backpressure. Heartbeats, token expiry, disconnects, terminal events and a stream lifetime limit bound the connection.

ETA estimates road distance from geographic distance, a road factor and an assumed speed. It includes remaining pickup handling and relevant intermediate route stops. A customer sees no companion order details. ETA is unavailable before assignment and when the rider is offline. Delivery returns zero ETA and clears the position.

## Support and operations

The service verifies the caller's ownership before Groq tool selection. It holds no database connection across the provider call. The server binds read-only tools to the authorized order, then renders facts from a fresh snapshot. Delay checks use the relevant payment, acceptance, readiness and assignment times. Missing required timestamps yield UNKNOWN. A deterministic fallback covers provider errors and absent credentials.

Rate limits use atomic PostgreSQL updates per actor and policy. This coordinates multiple function instances and costs a database write on each limited request. Admin pressure analytics expose local demand and capacity without giving public access to admin credentials.

## Trade-offs and limits

- A single transactional database simplifies reservation correctness. Popular restaurants can still produce lock contention and extra candidate scans. Watch queue age, retries and first-offer latency.
- Polling SSE works across independent serverless instances. Each connection adds query load. The local 100-connection run measured 500 of 500 expected movement deliveries. It does not establish a maximum supported production connection count.
- Straight-line distance and a road factor avoid a paid maps service. Traffic, one-way streets and restaurant queues can change real trip time.
- The local simulator measures end-to-end application behavior with a local worker. Production uses a managed queue and a remote database. Use separate live smoke evidence for that path. The 50,000 orders/day design goal still needs a sustained workload study.
