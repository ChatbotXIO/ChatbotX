---
name: testing-workflow
description: Use when adding or changing tests, or before considering a change done, in ChatbotX. Documents the real verification gate sequence (lint → types → test → coverage), where tests live, the Vitest setup, and the coverage threshold that must not be silently bypassed. Read before writing tests or claiming a task is verified.
---

# Testing Workflow (ChatbotX)

The verification gate every change passes before it is "done". CI runs Types, Lint, and Tests on every PR and on push to `main` (`.github/workflows/ci.yml`), so a failure here blocks the merge — run the gate locally first rather than discovering it in CI.

## The gate sequence (run in order, fix before advancing)

1. **Lint** — `pnpm lint` (Ultracite/Biome). Use `pnpm fix` to auto-fix, never hand-format.
2. **Types** — `pnpm --filter <app|package> check-types` for every workspace you touched.
3. **Test** — run the affected package's Vitest suite.
4. **Coverage** — keep the 80% threshold (`packages/vitest-config/src/node.ts`). Do **not** set `VITEST_SKIP_COVERAGE_THRESHOLDS` to dodge it — that silently nulls all thresholds and hides under-coverage.

### Focused Vitest runs

For a single test file, invoke Vitest directly and cap its local worker pool:

```bash
VITEST_MAX_WORKERS=1 pnpm --filter <workspace> exec vitest run <relative-test-path>
```

`packages/vitest-config/src/node.ts` honors `VITEST_MAX_WORKERS`; it bounds memory even if the selected scope grows. NEVER use `pnpm --filter <workspace> test -- <relative-test-path>` for a focused run: the forwarded `--` can make Vitest ignore the path and run the entire workspace suite. To confirm the selected scope without executing tests, run:

```bash
pnpm --filter <workspace> exec vitest list <relative-test-path>
```

### Database-backed tests (`test:db`)

`pnpm --filter @chatbotx.io/database test:db` runs every `__tests__/integration` file against the database in `.env`: first in parallel (`test:db:parallel`), then the plan-sensitive `conversion-destination-repository` file alone and one at a time (`test:db:plans`). The two scripts are chained, so a file name after `test:db` only filters the second part. Run one file with `pnpm --filter @chatbotx.io/database test:db:parallel <file>`, or `test:db:plans` for the plan file. Business integration tests: `pnpm --filter @chatbotx.io/business test:db` runs them in parallel (`test:db:parallel`), then the `*conversion*-db` files one at a time (`test:db:conversions`): they run global jobs (pending redrive, history backfill, prune, rollup) that act on every workspace, so in parallel they reach other files' rows and deadlock with their cleanup. One file: `cd packages/business && pnpm exec dotenv -e ../../.env -- vitest run --dir __tests__/integration <file>`.

## Where tests live

- App/package/integration-level tests (actions, routes, API behavior, cache, worker behavior, cross-boundary): `<workspace>/__tests__/` — e.g. `apps/builder/__tests__`, `apps/worker/__tests__`, `packages/sdk/__tests__`, `integrations/messenger/__tests__`.
- Narrow unit/component tests owned by one module: colocated `src/**/__tests__`.

## Test design (AAA + behavior names)

- Arrange–Act–Assert structure.
- Name by behavior: `test('throws ChannelError when sourceConversationId is missing')`, not `test('works')`.
- Test the boundary that matters: actions, routes, repositories, worker handlers, channel send/receive.
- Mock the database client for unit tests; use the repository/service layer, never `db` directly.

## Testing TanStack Query hooks

Mock `@/lib/orpc/orpc` (`vi.hoisted` + `vi.mock`, same pattern as
`chat-store.test.ts`) so the hook's underlying `client.*` call is a spy, then
wrap the component under test in a fresh `QueryClientProvider` per test
(`new QueryClient({ defaultOptions: { queries: { retry: false } } })`) so
query state doesn't leak between tests. See `__tests__/use-ai-agents.test.tsx`
for the reference: dedup across two readers, `enabled` guard on missing input,
error surfacing without throwing, and invalidation triggering a refetch.

## What to test first (highest signal in this repo)

- New oRPC route / server action → its happy path + auth-scoping + one failure path.
- New public procedure (required for every feature/operation — AGENTS.md invariant 23) → it appears in the generated spec with a sane `operationId`/`summary` (`public-spec-operations.test.ts`, `public-spec-mcp.test.ts`), and a token without its scope is rejected (add it to the area's `apps/builder/__tests__/<area>-public-scope.test.ts`, or create one following `workspace-token-scope-enforcement.test.ts`).
- Result-returning public procedure (link, preview, test run, stats, export, AI generation) → assert the response is the machine-usable result (the `url`, ids, JSON fields) and that it equals what the UI path gets from the same shared function; if it has side effects (sends, runs, spends quota), assert it is `POST` so a `read_only` token cannot call it.
- New service method → unit test in `packages/business/__tests__`, mocking the repositories/services it calls — this is the layer that carries validation, cache invalidation, and events, so it's the highest-signal place to test new business logic (see `.agents/rules/data-access.md`).
- New repository method → query correctness incl. `workspaceId` scoping.
- New worker consumer → success / error / retry / idempotency on re-run.
- New channel integration → webhook receive parse + outgoing send mapping.
- Public handler and private action converge on one service method → assert both call sites resolve to the same method call, with only the caller's scope differing. See `apps/builder/__tests__/contacts-crud-public-api.test.ts` (public, unscoped) alongside `apps/builder/__tests__/contacts-permissions.test.ts` (private, scoped) — both exercise `contactService.list`/`count`, never a parallel implementation.

## Messaging hot paths

For changes under `packages/analytics/src/repositories/**`, `packages/business/src/quota-enforcement/**`, `apps/worker/src/integration/handlers/received-message.ts`, or `apps/worker/src/chat/**`:

- Treat contact/message persistence as delivery-critical. A non-critical analytics, billing, advertising, or activity side effect inside its transaction must be moved after commit/event delivery or isolated in a nested transaction/savepoint that degrades safely.
- For `INSERT … SELECT`, enumerate every non-null target column in the target list and select a value for each one; add explicit casts where source and target types differ. Never approve a string-only SQL mock as proof that the query is executable.
- Add a behavior test for the failure boundary: the primary message/contact transaction commits when the non-critical side effect throws, while the failure is observable.

## Stop condition

A change is verified only when lint + the touched packages' `check-types` + the affected tests all pass, with coverage at/above threshold (not skipped). If you cannot run a gate, say which and why — do not report "verified" on an unrun gate.

## Templates tests

Touching a template-copied kind requires: an adapter unit test (collect drops history/secrets; insert remaps, skips-with-warning, never widens), a service guard test, the hard-coded-list tests (`template-sync-handler-coverage`, `template-category-counts-share`, `template-service-authorization`, `template-install-order`), and a DB test (`packages/business/__tests__/integration/template-tools-*-db.test.ts` pattern: install → View-only refusal → normal `update` round trip → uninstall). Run DB tests one file at a time. See `template-integration` section 7 and `docs/templates-testing.md`.
