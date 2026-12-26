# Security and release checks

## Boundaries

- Keep credentials in the local environment or deployment settings. The evaluation webhook key belongs only in the evaluation environment. Use a different random secret for local tests. Never put a bearer token or a database URL in a screenshot, issue, test report or commit.
- The evaluation deployment intentionally issues scoped role tokens through the enabled actor endpoint. Anyone with access can create fixtures there. Use a dedicated evaluation database, keep real customer information out of it and disable the hook on deployments outside evaluation.
- Authorization checks use the active actor and resource ownership. A rider or restaurant resource ID can differ from the JWT subject. Admin access is issued separately. Do not publish admin credentials.
- Payment verification uses the exact signed bytes, timestamp and amount. Use the original payload bytes for verification. Treat a valid provider signature as authentication of the event, never as permission to repeat a successful payment.
- Limit Groq inputs to the sanitized question and allowed tool definitions. Support tools are read-only and bound to the authorized order. Avoid sending personal information in questions. The server renders facts from the database.
- For rate limiting, migration 004 stores one row per actor and policy. A later window reuses that row. New actors can still increase table size. Monitor the number of actors and rows, especially when the evaluation hook is on.

## Before a release

Run a redacted history scan over all available Git refs, scan the tracked snapshot, and inspect dependency advisories locally. A shallow checkout cannot establish full history coverage. A clean scan is only evidence for the inputs and rules used. If a real credential was committed, stop publication and arrange revocation and replacement. Removing the file from HEAD alone leaves history accessible.

```sh
npm audit --omit=dev
npm ls minimatch zod @vercel/queue @vercel/schedules @vercel/cli-config --all
npm run check
npm run test:integration
npm run build
npm exec -- vitest run tests/smoke-batching-surge-helpers.test.ts
git diff --check
```

Use the isolated local test database. Inspect an advisory's affected range and dependency path before changing the lockfile. Validate upgrades with a clean install, tests and another audit. Keep historical findings separate from current scan results.

The batching and surge smoke tests can create orders. Their cleanup should confirm each run's orders using the owning customer, cancel only where the state machine permits it and resolve later states with the fixture rider where possible. Investigate any reported unfinished IDs. A failed cleanup must leave the primary test failure visible. Keep load tests local.

In the production logs look for both `dispatch_recovery_start` and `dispatch_recovery_complete` for a scheduled invocation. Successful deployment and regular queue delivery do not establish that this separate schedule has fired.

## Release review at 64fff8b

The recorded Gitleaks scan of 100 reachable commits reported 10 generic API-key matches in the history and 10 in the tracked snapshot. All matched paths were test files. These sets overlap. The working edits scan reported zero matches. A test filename alone cannot establish whether a credential is safe. Confirm each match is synthetic and has never been used in a deployed environment. Never suppress an entire test directory.

The original lockfile had five production audit entries for three distinct advisories. The direct app dependency used Zod 4.6.7. A copy under `@vercel/cli-config@0.3.1` pinned 4.1.11, affected by [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). Verify the installed dependency tree and audit after any change to the pin.

The queue SDK declared `minimatch ^10.2.4` and resolved 10.2.6. The two advisories [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) together require at least 11.0.8 on the 11.x line. That version is outside the declared range. Prefer a compatible upstream queue release and rerun dispatch, expiration, and recovery checks. The audit shows package presence. Reachability from public requests has not been established.
