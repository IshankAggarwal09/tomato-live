# Surge-Aware Rider Assignment (`Bonus Feature 3A`)

## Demand & Supply Definitions

- **Demand (`waitingOrders`)**: Distinct `READY` orders with `payment_status = 'SUCCEEDED'` belonging to restaurants within `SURGE_ZONE_RADIUS_METERS` (`ST_DWithin` over `geography(Point, 4326)`) that have no `ACCEPTED` offer and no unexpired `PENDING` offer.
- **Supply (`availableCapacitySlots`)**: Unoccupied `rider_capacity_slots` belonging to active riders with active linked actors and a location received within the previous 60 seconds inside the catchment area.

## Pressure Classification Policy (`src/modules/surge/surge.policy.ts`)

- `waitingOrders === 0`: `NORMAL` (`pressureRatio = 0`)
- `availableCapacitySlots === 0`: `CRITICAL` if `waitingOrders > 1`, `BUSY` if `waitingOrders === 1` (`pressureRatio = null`)
- Otherwise `pressureRatio = waitingOrders / availableCapacitySlots`:
  - `<= 1`: `NORMAL`
  - `> 1 && <= 2`: `BUSY`
  - `> 2 && <= 4`: `SURGE`
  - `> 4`: `CRITICAL`

## Adaptive Search Radius & Retry Policy

- **Step A**: Always search `DISPATCH_RADIUS_METERS` (`5000m`) first with bounded pagination (`limit = 50`, up to `10` pages = `500` candidates).
- **Step B**: Only if no eligible rider is found in the base radius, compute `getDispatchPressureSnapshot`.
- **Step C**:
  - `NORMAL` / `BUSY`: keep base radius.
  - `SURGE`: expand up to `min(SURGE_MAX_RADIUS_METERS, base * 1.25)` (`6250m`).
  - `CRITICAL`: expand up to `min(SURGE_MAX_RADIUS_METERS, base * 1.5)` (`7500m`).
- **Step D**: When online riders exist in the zone, cap retry backoff to `SURGE_BUSY_RETRY_CAP_MS` (`10000ms`), `SURGE_HIGH_RETRY_CAP_MS` (`5000ms`), or `SURGE_CRITICAL_RETRY_CAP_MS` (`3000ms`).

## Concurrency & Safety

- Pressure snapshots are advisory only; final assignment still enforces `pg_advisory_xact_lock`, active rider/actor checks, 60s freshness, batching detour limits, and `uq_rider_offers_live_slot` / `uq_rider_offers_live_order`.
