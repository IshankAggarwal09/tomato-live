# AI Usage Log

## Phase 1 — Project Foundation

- **Work Performed:** Initialized `tomato-live` repository structure, TypeScript/ESLint/Prettier/Vitest configuration, Express 5 app factory, Zod env validation, Pino logging, `AppError` & centralized error handling, OpenAPI/Swagger UI, GitHub Actions CI, and Phase 1 tests.
- **Key Decisions:** Separated `createApp` from `server.ts` for testability and serverless compatibility; captured `req.rawBody` in `express.json` for future webhook HMAC verification.
- **Verification:** Ran `npm run check` (`lint`, `format:check`, `typecheck`, `test`), `npm run build`, and verified live HTTP responses on `/`, `/healthz`, `/openapi.json`, and `/docs/`.

## Phase 2 — Database Infrastructure and Data Model

- **Work Performed:** Added `compose.yaml` (`postgis/postgis:16-3.4`), extended `src/config/env.ts`, implemented `src/db/` (`pool.ts`, `query.ts`, `transaction.ts`, `health.ts`, `migrate.ts`, `queries/nearbyRiders.ts`), added `GET /readyz`, created `migrations/001_init_schema.{up,down}.sql`, added `tests/integration/database.test.ts`, updated CI, and wrote `docs/DATABASE.md`.
- **Verification:** `npm run check` (`lint`, `format:check`, `typecheck`, `test` — 13/13 unit tests) and `npm run build` passed. `npm run test:integration` was not executed locally because the Docker daemon was not running.
