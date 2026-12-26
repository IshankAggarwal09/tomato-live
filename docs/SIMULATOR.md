# TOMATO LIVE — Simulator Guide

## Overview

The simulator (`scripts/simulator/index.mjs`) exercises the full authenticated HTTP API and asynchronous local PostgreSQL dispatch worker (`src/workers/dispatchWorker.ts`) against an isolated local test database (`TEST_DATABASE_URL`).

## Commands

- `npm run simulate:baseline` — 200 orders, 100 riders, 60s arrival window
- `npm run simulate:evaluation` — 300 orders, 100 riders, 120s arrival window
- `npm run simulate:burst` — 100 orders, 20 riders, 10s arrival window (contention test)
- `npm run simulate -- --orders=20 --riders=10 --duration=10 --drain=45` — custom CLI parameters

## Environment Isolation

- Requires `TEST_DATABASE_URL` pointing to `127.0.0.1` or `localhost` with a database name containing `test`.
- Refuses `NODE_ENV=production`, remote hosts, or `neon.tech` URLs.
- Disables AI support (`AI_SUPPORT_ENABLED=false`) so no Groq quota is consumed.

## Scheduling & Movement

- **Location loop**: Every `5000ms` (`--ping-ms=5000`), each rider sends `POST /api/riders/:id/location`.
- **Offer polling loop**: Every `1000ms` (`--offer-poll-ms=1000`), riders with available capacity poll `GET /api/riders/:id/offers`, accept valid offers, and progress `PICKED_UP -> DELIVERED`.

## Integrity Audit

After drain, `scripts/simulator/integrity.mjs` runs read-only PostgreSQL queries scoped to the run's order/rider IDs to verify:

- Zero double assignments, zero late acceptances, zero leaked offers/jobs on delivered orders.
- Half-open interval sweep-line check for historical capacity (`PENDING + ACCEPTED`) and slot-overlap violations.
- Mutually exclusive offer state counts (`PENDING`, `ACCEPTED`, `COMPLETED`, `EXPIRED`, `REJECTED`, `CANCELLED`) and assignment reuse operations (`sum(max(N - 1, 0))`).
