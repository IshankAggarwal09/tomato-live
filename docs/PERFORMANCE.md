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
