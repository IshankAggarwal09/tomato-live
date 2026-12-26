# TOMATO LIVE — Local Performance & Load Test Report

## Test Environment

- **Runtime**: Node.js `v24.17.0` on macOS (local)
- **Database**: PostgreSQL 16 + PostGIS 3.4 (isolated Docker test container on `127.0.0.1:5435`)
- **Dispatch Worker**: Local `src/workers/dispatchWorker.ts` (`DISPATCH_POLL_INTERVAL_MS=250`, `DISPATCH_BATCH_SIZE=25`)
- **Note**: These are local PostgreSQL/PostGIS worker measurements, not a sustained production Vercel Queue load test or proof of 50,000 orders/day.

## Profiles

- **Baseline (`simulate:baseline`)**: 200 orders, 100 riders (capacity 2), 60s arrival window, 5000ms location pings, 1000ms offer polling.
- **Evaluation (`simulate:evaluation`)**: 300 orders, 100 riders (capacity 2), 120s arrival window, 5000ms location pings, 1000ms offer polling.
- **Contention Burst (`simulate:burst`)**: 100 orders, 20 riders (capacity 2, max 40 simultaneous slots), 10s arrival window.

## Recorded local evaluation

Run `a5368714` used the local worker, PostgreSQL/PostGIS, 100 moving riders, a 120-second submission window, five-second location pings and one-second offer polling.

```sh
npm run simulate -- --orders=300 --riders=100 --duration=120 --offer-poll-ms=1000
```

| Duration from READY |    p50 |      p95 |      p99 |
| ------------------- | -----: | -------: | -------: |
| First offer         | 162 ms |   272 ms |   292 ms |
| Accepted assignment | 679 ms | 1,124 ms | 1,218 ms |

All 17,834 HTTP requests succeeded, including 2,971 location updates. Of 300 submitted orders, 241 finished within 120 seconds and the remaining 59 completed during the drain. Total elapsed time was 149.147 seconds. The audit reported zero double assignments, capacity violations, slot overlaps, late acceptances and leaked jobs or offers. These timings include polling by simulated riders and cannot be used as hosted queue latency.

In a separate tracking run, 100 subscribers across 10 orders received all 500 expected movement deliveries over five rounds. Five riders each carried two orders. Movement latency p95 was 1,993 ms with two-second server polling and five-second pings. No missing, duplicated or incorrect deliveries were reported.
