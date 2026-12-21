# AI Usage Log

## Phase 1 — Project Foundation

- **Work Performed:** Initialized `tomato-live` repository structure, TypeScript/ESLint/Prettier/Vitest configuration, Express 5 app factory, Zod env validation, Pino logging, `AppError` & centralized error handling, OpenAPI/Swagger UI, GitHub Actions CI, and Phase 1 tests.
- **Key Decisions:** Separated `createApp` from `server.ts` for testability and serverless compatibility; captured `req.rawBody` in `express.json` for future webhook HMAC verification.
- **Verification:** Ran `npm run check` (`lint`, `format:check`, `typecheck`, `test`), `npm run build`, and verified live HTTP responses on `/`, `/healthz`, `/openapi.json`, and `/docs/`.
