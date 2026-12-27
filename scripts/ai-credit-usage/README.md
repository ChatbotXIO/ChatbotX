# AI credit usage verification

Run from the repository root. Requires local PostgreSQL/Redis configured in `.env`, Node 24, Python 3 and Chrome. No migration is applied. Run each step sequentially.

## Memory-guarded typecheck

```sh
python3 scripts/ai-credit-usage/guard.py --rss-mb 11264 --reserve-mb 6144 --timeout 1200 -- node --max-old-space-size=10240 apps/builder/node_modules/typescript/bin/tsc --noEmit -p apps/builder/tsconfig.json
```

The guard monitors the entire process group once per second, preserves 6 GiB system available RAM, and terminates only the command it started when the RSS ceiling/reserve/timeout is exceeded. This invokes the real Builder TypeScript program, including tests, with explicit heap and process-tree RSS limits. Do not run Next, browser or another typecheck simultaneously.

## Seed isolated users and recorded history

```sh
pnpm --filter builder exec dotenv -e ../../.env -- node ../../scripts/ai-credit-usage/seed.mjs
```

Only loopback PostgreSQL URLs are accepted (`0.0.0.0` is normalized to `127.0.0.1`). Each invocation creates unique `@ai-credit-e2e.invalid` users, named fixture workspaces, password credentials, quotas and ledger records. Existing users and provider configurations are untouched. AI remains disabled and no paid provider is called. The fixture includes a payer who is a member elsewhere, inaccessible transferred/deleted workspace history, pending/free/failed calls, decimal fees and more than one cursor page. Additional users cover missing quota, zero allowance, negative balance, and an expired plan. A private mode-0600 fixture file is stored at `/tmp/ai-credit-usage-fixture.json`; never commit it. Override `AI_CREDIT_FIXTURE` for independent runs.

## Start only the Builder and run real UI checks

```sh
pnpm --filter builder exec dotenv -e ../../.env -- node ../../scripts/ai-credit-usage/server.mjs
# In a second shell, after the typecheck has finished:
node scripts/ai-credit-usage/ui.mjs
```

The server binds only loopback port 3137 (override `AI_CREDIT_PORT`), with a 4 GiB JS heap, 10 GiB process-tree RSS ceiling, 6 GiB system reserve and a one-hour timeout. It does not start workers or build the monorepo. `ui.mjs` uses headless Chrome, real email/password sign-in, real Builder routes and real database-backed APIs. It does not intercept or mock requests. Browser assertions and desktop/mobile screenshots are written to `/tmp/ai-credit-usage-e2e` (`AI_CREDIT_ARTIFACTS`). Set `AI_CREDIT_BASE_URL` when using a different local port. When reusing a local Builder configured with a canonical origin, set `AI_CREDIT_AUTH_ORIGIN` to that already-trusted origin for the test sign-in request; this does not change application authentication settings.

Resource-guard regression checks: `python3 scripts/ai-credit-usage/test_guard.py` (64 MiB maximum test allocation). A resource limit or timeout always returns nonzero, even if Next exits gracefully after SIGTERM.

The data are synthetic fixtures on a real local app/database. Passing these tests is not production-data acceptance. Stop the temporary server after testing.

## Cleanup

```sh
pnpm --filter builder exec dotenv -e ../../.env -- node ../../scripts/ai-credit-usage/seed.mjs --cleanup
```

Cleanup checks exact fixture user IDs/emails, then removes only the recorded run ID, fixture workspaces and those users. Keep the private fixture file until cleanup succeeds; do not overwrite it with another seed first.

For a full sequential run, use `node scripts/ai-credit-usage/run.mjs`. If a previous fixture file exists, first run the cleanup command above, or set a different `AI_CREDIT_FIXTURE` path. It stops if typecheck or seed fails, starts the guarded local Builder, runs the browser checks, then shuts down its server. Logs and a run summary are stored in the artifact directory. It leaves only the dedicated fixture data for manual inspection.
## Targeted UI follow-up

The browser suite checks personal account reporting only, including missing/negative quota, member `getStatus` privacy, and removal of the old workspace page/API. `AI_CREDIT_SCOPE` is no longer needed. Reports still filter and allocate by workspace. Media feature choices are tested even when the retained seed has only chat/embedding calls. Results are local fixture verification, not production-data acceptance.
