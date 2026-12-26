# Intelligent Two-Order Route Batching (`Bonus Feature 2A`)

## Original Requirement

> "Batching 2 orders on one route to one rider."

The dispatch engine must evaluate geographic route compatibility before offering a second order to a partially occupied rider, rather than relying solely on unoccupied capacity slots.

---

## Route Planning Algorithm

The pure route planner (`src/modules/batching/routePlanner.ts`) evaluates:

1. **Single uncollected order** (`PA -> DA`)
2. **Single already-picked-up order** (`DA`)
3. **Two uncollected orders** (`PA -> PB -> DA -> DB`, `PA -> PB -> DB -> DA`, `PB -> PA -> DA -> DB`, `PB -> PA -> DB -> DA`)
4. **One already-picked-up order + one new order** (`PB -> DA -> DB`, `PB -> DB -> DA`)
5. **Two already-picked-up orders** (`DA -> DB`, `DB -> DA`) for route reconstruction

### Key Invariants

- **Pickup-before-delivery**: Delivery stops are never scheduled before their corresponding pickup stop.
- **No duplicate pickup stops**: Already `PICKED_UP` orders omit pickup stops.
- **Shared restaurant handling**: When two consecutive pickups occur at the same `restaurantId`, `ETA_PICKUP_HANDLING_SECONDS` is counted once rather than twice.
- **Sequential-only exclusion**: Sequential routes (`PA -> DA -> PB -> DB`) are excluded from shared two-order batching.
- **Deterministic tie-breaking**: Among acceptable routes, prefer:
  1. Lowest total estimated route duration (`total_eta_seconds`)
  2. Lowest maximum individual customer detour (`max_extra_distance_meters`)
  3. Lowest total route distance (`total_distance_meters`)
  4. Lexicographic stop sequence key

---

## Geographic Distance & ETA Assumptions

- **PostGIS Distance Matrix**: `computeDistanceMatrix` in `src/modules/batching/batching.repository.ts` computes pairwise `ST_Distance(geogA, geogB)` in metres over `geography(Point, 4326)` in a single bounded SQL query (`UNNEST` + `CROSS JOIN`).
- **Point-to-point estimates**: Travel distances are straight-line PostGIS geography distances scaled by `ETA_ROAD_FACTOR` (default `1.3`) and divided by `ETA_AVG_SPEED_KMH` (default `20 km/h`). These are geospatial travel estimates, not live road-network or traffic routing.

### Individual Customer Detour Calculations

For each order $i \in \{A, B\}$, a solo baseline is computed from the same rider position:

- `additionalDistance_i = max(0, batchedDistanceUntilDelivery_i - soloDistance_i)`
- `additionalEta_i = max(0, batchedEtaUntilDelivery_i - soloEta_i)`

---

## Batching Eligibility Policies

Configured in `src/config/env.ts`:

- `BATCHING_ENABLED=true`
- `BATCHING_MAX_PICKUP_DISTANCE_METERS=1500`
- `BATCHING_MAX_EXTRA_DISTANCE_METERS=1500`
- `BATCHING_MAX_EXTRA_ETA_SECONDS=300`
- Maximum shared batch size: `2` orders.

Rejection reasons include: `BATCHING_DISABLED`, `NO_AVAILABLE_SLOT`, `RIDER_OFFLINE`, `RIDER_INACTIVE`, `PICKUPS_TOO_FAR`, `CUSTOMER_DETOUR_EXCEEDED`, `CUSTOMER_ETA_EXCEEDED`, `NO_FEASIBLE_ROUTE`, `UNSUPPORTED_ROUTE_STATE`, `LOCK_CONTENTION`.

---

## Nearest Eligible Rider & Pending Reservation Handling

- `processSingleDispatchJob` processes candidates in deterministic nearest-distance order (`findNearbyEligibleRiders` with bounded pagination: `limit = 50`, up to `4` pages).
- Empty riders use the normal single-order path.
- Partially occupied riders are evaluated for two-order compatibility; incompatible candidates are skipped immediately to the next nearest eligible rider.
- Both `PENDING` (non-expired) offers and `ACCEPTED` (`READY`/`PICKED_UP`) orders participate in compatibility checks, while `getAcceptedRiderRoute` only exposes `ACCEPTED` orders.

---

## Concurrency & Lock Ordering

To prevent two concurrent workers from evaluating different orders against the same empty rider simultaneously and creating an incompatible batch:

1. Inside `SAVEPOINT sp_offer`, each candidate evaluation acquires a transaction-scoped per-rider advisory lock:
   `pg_advisory_xact_lock(hashtext('rider_batch'), hashtext(rider_id::text))`
2. After acquiring the lock, the worker re-reads the rider's active status, location freshness (`60s`), and live reservations (`PENDING` + `ACCEPTED`) from PostgreSQL.
3. If incompatible, it rolls back to `sp_offer` and moves to the next candidate.
4. Canonical lock order: `dispatch_jobs -> orders -> rider_offers (order) -> pg_advisory_xact_lock(rider_batch) -> rider_capacity_slots`.

---

## Complexity & Known Limitations

- **Complexity**: $O(1)$ per candidate (at most 5 points $\implies \le 10$ pairwise distances in 1 SQL query, at most 4 permutations).
- **Limitations**: Maximum shared batch size is 2 orders; riders with `capacity > 2` are not offered 3+ order batches in this phase.
