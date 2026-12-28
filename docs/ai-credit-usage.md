# AI credit usage

The home AI Credit tab and account-rail usage require billing and an active, supported AI Platform provider with a configured key for the serving tenant. ChatbotX checks the platform admin's provider; white-label hosts check their tenant owner's provider, never falling back to ChatbotX. The server resolves this flag once per page request. Without availability, `/?tab=ai-credit` displays Workspaces and no balance query is mounted. This is a UI visibility rule; existing tenant/payer authorization and historical report APIs remain unchanged.

Builder account home offers `/?tab=ai-credit`, with a used/limit progress row in the existing account rail. Reporting is personal only: balance, totals, workspace allocation/filter, chart, history/detail and CSV. There is no workspace report page, AI Agents usage tab, workspace-token API or workspace report CLI/MCP group. The earlier prototype plan's workspace-report scope was withdrawn by the user on 2026-12-27.

## Data and privacy

Personal reports select the authenticated payer (`ownerId`) and server-resolved host tenant, validated against the persisted user or their owned tenant. They do not depend on membership in the currently selected workspace and do not require resale privileges.

Historical workspace IDs survive transfer/deletion. Current workspace names are returned only while the payer still owns the workspace in the same tenant and it is not scheduled for deletion. Other entries use an unavailable-workspace label. All list/detail/aggregate/export paths share these filters. Cursor values only select the next position; they cannot replace authorization scope.

Account balances come directly from `UserQuota`, combining Monthly + Lifetime limit and used, with SQL numeric subtraction for remaining (see [Balance](#balance)). They do not change with report filters. Missing quota is null; a negative balance and over-limit usage remain visible for the lifetime part, while monthly used is shown capped at its limit (the raw count stays in `monthlyAiCreditsUsed`). Progress is capped at 100%, including explicit zero-limit handling. All credit displays use the shared `apps/builder/src/lib/ai-credit-format.ts` formatter: at most three decimal places, locale-aware separators and no forced trailing zeros. This includes the account rail and balance, personal totals, allocation, chart axes/tooltips, history/detail, and AI Platform administration credit displays. Exact six-decimal quota amounts remain in amount tooltips. Nonzero sub-milli amounts use `<0.001` or `>-0.001` (localized), preserving their sign instead of displaying zero. Stored values, API/CSV precision, report calculations and USD price formatting are unchanged.

### Balance

`getBalance` returns `limit`, `used` and `remaining` for the whole account, plus the same three amounts for each part under `monthly` and `lifetime`. The parts always add up to the totals, and `limit - used = remaining` holds for each of them.

| Part | `limit` | `used` |
| --- | --- | --- |
| `monthly` | `monthlyAiCreditsLimit`: the plan's monthly credit plus unexpired period grants | `least(monthlyAiCreditsUsed, monthlyAiCreditsLimit)` |
| `lifetime` | `aiCreditLimit`: the plan's lifetime credit (`aiCreditPlanGranted`) plus lifetime grants | `aiCreditUsed` |

- A call spends the monthly part first, then the lifetime part. Admission checks the same total `remaining`.
- Monthly usage counts only up to the monthly limit. When a plan change or an expired grant lowers that limit below what was already used, the monthly part is 0 and the lifetime credit is untouched. Only the lifetime part can be negative.
- `userQuotaService.resetUsageMonth` sets `monthlyAiCreditsUsed` and `monthlyAiCreditPlanOverUsed` back to 0 together with the other monthly counters, for every plan type (see `docs/mac-counting.md`). It never changes `aiCreditUsed`.
- Billing writes the limits, `aiCreditPlanGranted` and `monthlyAiCreditPlanGranted` (the plan's own share of the monthly limit). OSS writes the used counters.
- Two columns have both writers. When a plan is lowered, billing moves the plan usage it no longer covers from `monthlyAiCreditsUsed` to `monthlyAiCreditPlanOverUsed`, so it is not charged to purchased monthly credit, and moves it back when the plan is raised in the same usage month. OSS adds usage to the first and only zeroes the second, at the monthly reset.

`PlatformAiCharge.creditsCharged` is the sole history source. No current pricing or legacy daily usage is added. Pending fees are null. Settled means finalized fees, not successful business execution. Calls count provider attempts, not messages. Zero-charge settled calls remain visible. There is no per-transaction Monthly/Lifetime split.

Feature choices include supported chat, embedding, text generation, image generation/editing/analysis, speech-to-text, text-to-speech and data extraction, plus unfamiliar recorded values. API/CLI/MCP use the recorded keys, for example `aiGenerateImage`, `aiEditImage`, `aiSpeechToText` and `aiTextToSpeech`. Choices remain available with empty or filtered history; selecting a feature with no calls returns an empty report. Known labels are translated consistently in the selector, chart and history/detail. The local seed contains only chat/embedding records; this is not a restriction of the reporting API.

New calls retain their model adapter's specific feature even inside a worker operation that mixes modalities. The worker operation still supplies replay identity and metadata. Older rows that recorded only a generic job name cannot be reliably reclassified and are left unchanged. No historical fees are recalculated.

The report page reads the ledger; saving a flow or choosing a filter does not create a charge. Attribution follows the actual Platform call, independently of the model's name:

| Report feature key | Producer / attribution |
| --- | --- |
| `chat` | Language-model calls using the chat capability without an explicit product feature |
| `embedding` | Platform embedding adapter (indexing/search) |
| `aiGenerateText` | Generate Text flow handler through `resolveFlowAIModel` |
| `aiGenerateTextAgent` | Shared AI Agent runner, including Platform agent replies |
| `aiGenerateImage` | Heavy Generate Image handler and image adapter |
| `aiEditImage` | Heavy Edit Image handler and image adapter |
| `aiAnalyzeImage` | Analyze Image handlers; retains this key even when using a chat model |
| `aiSpeechToText` | Platform transcription adapter |
| `aiTextToSpeech` | Platform speech adapter |
| `aiExtractData` | Extract Data handler for text, image and file input; all share this feature key |

An explicit product feature such as `feedPostWriter` remains distinct and is exposed as a recorded value. BYOK calls do not consume Platform credits. A saved step, skipped input or cached result that never starts a Platform provider call creates no new charge. Changed worker code must be running before new calls use the corrected attribution; an already-running old worker is not updated by changing the report UI.

Fee status is an advanced UI filter for pending/finalized/not-charged records, separate from task success. The internal free-grant flag is no longer a UI filter: a credit-funded grant can still have a zero-priced call, so it is not a reliable paid/free transaction classification. API/CLI/MCP retain the existing optional `free` filter for callers that explicitly need grant semantics; the displayed no-charge indicator uses the settled recorded amount.

All dates are UTC, inclusive on input; filtering and daily buckets use `createdAt`. Later settlement updates the earlier call date. The supported query window is the last 400 UTC calendar days, including today. Existing retention purges completed rows after 400 days; detailed completeness before ledger rollout is unknown and explicitly disclosed.

## Public API, CLI and MCP

All report operations require an account token with explicit `ai_credit_usage` scope; workspace credentials cannot use them. Public operations:

- `accountAiCreditUsage.getBalance`: `GET /v1/account-ai-credit-usage/balance`
- `accountAiCreditUsage.listWorkspaces`: `GET /v1/account-ai-credit-usage/workspaces`
- `accountAiCreditUsage.getOverview`: `GET /v1/account-ai-credit-usage/overview`
- `accountAiCreditUsage.listTransactions`: `GET /v1/account-ai-credit-usage/transactions`
- `accountAiCreditUsage.getTransaction`: `GET /v1/account-ai-credit-usage/transactions/{callId}`
- `accountAiCreditUsage.exportTransactions`: `GET /v1/account-ai-credit-usage/export`

Account operations are mounted under `/v1/account-ai-credit-usage` with operation prefix `accountAiCreditUsage`. They require an **account API token** explicitly granted `ai_credit_usage`. Existing account token scopes do not implicitly grant access. Workspace-bound credentials cannot read personal balances/reports.

Workspace choices use `accountAiCreditUsage.listWorkspaces` (`GET /v1/account-ai-credit-usage/workspaces`), shared with the session API. The selector no longer reads filtered allocations. It searches accessible names or retained IDs across 400 UTC days for the authenticated payer/tenant, independent of selected dates, workspace, feature or fee status. It returns 50 choices and `nextCursor`; workspace-token access is rejected, and transferred/deleted names stay masked. Search never matches inaccessible current names. A choice may have no calls in the selected report period. The UI loads additional pages on demand, keeps All/reset available, and preserves the selected label while switching filters.

The filter bar has four columns on desktop, two at intermediate widths and one on small screens. Date shortcuts, apply/reset and advanced filters share one toolbar; the active date preset and fee-status filter are indicated. Report notes and advanced help are collapsed by default.

Filters: `from`, `to`, optional `filterWorkspaceId`, `feature`, `status`, `free`. List pagination returns at most 50 records and `nextCursor`. Detail also honors report filters. Decimal amounts are strings. Overview returns totals, UTC days, feature totals and up to 100 workspace allocations plus an exact remainder. Totals and groups use one repeatable-read database snapshot.

CSV returns `{csv, filename, rows}` for all matching records, at most 31 UTC days and 5,000 rows. Exceeding either limit is rejected rather than silently truncated. UTF-8 BOM, CRLF, quoting and spreadsheet-formula protection are applied. No cost price, markup, credentials or provider diagnostics are returned.

The runtime OpenAPI spec drives CLI/MCP discovery; account tools remain hidden by default and searchable. Account operations advertise account-token authentication. Refresh the cached spec after release.

## Contract change

`aiPlatform.get`, `aiPlatform.update` and private `getStatus` no longer return `credits`. Model choices, selling prices, defaults and availability remain unchanged. Account owners use the dedicated balance operation. Workspace admins/members and workspace tokens receive no account balance.

## Release verification

Historical workspace-page checks below describe the former scope. The current feature is personal-only; see the account-only follow-up at the end.

Migration `20261227035010_ai_credit_owner_report_index` adds `PlatformAiCharge_owner_page_idx` on `(tenantId, ownerId, createdAt, callId)`. It builds concurrently to keep charge writes available, preserves a valid index on rerun and recovers an invalid index left by an interrupted build. After explicit user approval on 2026-12-27, only this migration was applied to the local database. The index is valid/ready with the expected columns, its migration hash matches the SQL file and other migration records are unchanged. Applying it to another environment still requires explicit approval.

The index decision was measured on a local temporary table with the ledger's existing indexes, 200,000 synthetic calls and 1,000 payers (200 calls per payer). Without the index, the core total query scanned 200,000 rows and the 51-row history query discarded 49,950 other-payer rows. With the index, both used the tenant/payer prefix without those discarded rows. The core total/history/workspace-group queries measured 38.48/17.69/92.54 ms before and 0.16/0.12/0.14 ms after. These measurements omit the metadata join and are not production latency estimates; validate the deployed plan on representative data after migration approval.

Database integration fixtures run in transactions and roll back. They verify numeric totals, UTC boundaries, scope, transfer/deletion, pending/free, cursor ties and quota arithmetic; they are not production acceptance. Confirm the deployment's ledger rollout date before declaring production acceptance.

Local verification on 2026-12-26:

- Database/business typechecks and the **full Builder TypeScript program, including tests**, passed. The full Builder check with regenerated Next/i18n types passed at a 9,003 MiB peak (266 seconds); an incremental check also passed at 3,567 MiB (18 seconds). The runner caps the process tree at 11 GiB, reserves at least 6 GiB of system available RAM, and runs heavy steps sequentially.
- 36 business/status regression tests, 50 Builder editor/home regression tests, 140 API/home/OpenAPI/MCP tests, 124 CLI command-name tests, and 2 real PostgreSQL integration tests passed. The authorization/home test files were rerun separately after final fixes: 25 passed; business/status was also rerun: 36 passed.
- **15 real Chrome E2E groups passed**, using isolated fixture users on local PostgreSQL and the actual Builder/API. Coverage includes account deep links and back/forward navigation, quota shortcut, exact decimal totals matching chart/allocation, retained inaccessible workspace history, pending/free states, cursor/detail/CSV, date filters independent of balance, desktop/mobile overflow, disabled AI, expired plans with zero credit, reader access and denied list/detail/export/aggregate, getStatus without owner balance, missing quota, and negative balance with progress capped at 100%.
- Desktop/mobile screenshots and quota edge screenshots were inspected. The existing workspace tab strip and history table scroll horizontally within their containers on mobile. The standalone realtime gateway was not started; its websocket reconnects fail locally, while report requests and browser assertions pass. No paid AI provider is called.
- Display consistency follow-up: a shared formatter now covers customer and administration credit amounts. The full Builder typecheck passed under a 5 GiB heap / 6 GiB RSS cap (4,694 MiB peak, 40 seconds), and 20 focused format/transaction/model UI tests passed.
- The display follow-up browser run against the existing local Builder on port 3123 passed 9 account/API/desktop/mobile groups, including `35.3 / 150` with the exact quota in its tooltip. Workspace navigation timed out after 240 seconds; a separate authenticated workspace probe also timed out. The remaining workspace groups were not reverified in this run. The earlier 15-group result above belongs to the previous complete run. Follow-up results are in `/tmp/ai-credit-consistent-e2e/results.json`.
- Three resource-guard regression tests passed, including graceful-child exit after a forced memory stop (the guard still returns failure). Seed cleanup was tested against only its own fixture IDs before reseeding.

The earlier local verification harness ran typecheck → seed → guarded Builder → browser checks → server shutdown. That run passed (typecheck/seed/UI all exit 0); Builder peaked at 7,152 MiB and its listener was confirmed stopped afterward. It retained four fixture users, three workspaces and 64 ledger rows for manual inspection, with credentials in a mode-0600 file outside the repository. Historical JSON results, CSV, screenshots and private logs are in `/tmp/ai-credit-usage-e2e`. The local helper scripts are excluded from this change; these results document the earlier run, not a shipped verification command.

Feature/filter follow-up on 2026-12-27:

- 42 charge-ledger tests passed, including a regression reproducing worker job names overwriting Image/STT/TTS/embedding and verifying distinct calls and replay suppression. Six focused Builder filter/format tests passed, including media selection, unknown recorded features, and advanced fee status without a billing-mode selector.
- Business source typecheck passed under a 3.5 GiB heap cap (2,480 MiB RSS peak). Both the full Builder program and the repository's lighter `tsconfig.check.json` exceeded the 5 GiB heap limit (source-only RSS peak: 5,346 MiB). Further memory increases were not attempted. No Builder typecheck pass is claimed for this follow-up.
- The guarded account browser run against the existing Builder on port 3123 timed out after 180 seconds while loading the initial account page; an independent health request also timed out. No browser assertion group passed in this follow-up. Artifacts are in `/tmp/ai-credit-feature-e2e`; no provider calls or history changes were made.
- Agent instructions, invariants, locale-key parity and translation validation passed. Targeted changed-source lint passed. Full `pnpm lint` reached Biome and reported 282 errors in the existing prototype files and user-owned `apps/worker/package.json`, plus oversized locale-file warnings; those unrelated files were preserved.

Workspace selector/UX follow-up on 2026-12-27:

- The regression was caused by building workspace choices from the filtered allocation result. The new account list operation is independently scoped and does not accept report filters.
- 31 Builder API/filter/home tests, 20 business tests, 2 real PostgreSQL tests, 59 OpenAPI tests, 56 MCP tests and 124 CLI command-name tests passed. Database tests cover search, paging, tenant/payer isolation, retained deleted IDs and masked names; fixtures roll back.
- **11 account Chrome E2E groups passed** on the existing local Builder, including applying workspace A, switching to another retained workspace, searching/clearing the search, resetting to All, exact totals, CSV, media/fee filters and desktop/mobile layout. The final rerun also checks the open workspace picker stays within the mobile viewport and closes with Escape. Desktop/mobile screenshots were inspected. These account checks are not a new workspace-route E2E run. Artifacts: `/tmp/ai-credit-options-e2e`.
- Database source typecheck passed at 882 MiB RSS; business source typecheck passed at 2,510 MiB. Checks ran sequentially under memory guards. Full Builder typecheck was not repeated after the documented 5 GiB heap failures; it remains a release check on a machine with sufficient memory.
- Changed-file lint, invariants and i18n passed. Full lint still reports the same 282 errors in preserved prototype/worker-package files and three oversized locale warnings.

Feature persistence audit on 2026-12-27:

- 106 AI adapter/middleware tests passed, including a new factory-to-charge attribution test for every dropdown key and all three Extract Data input types. The SDK factories are real; grant/billing and provider responses in these unit tests are mocked. Explicit product features are also preserved.
- 57 worker handler tests passed, including assertions for Analyze Image, Generate Text, Extract Data (text/image/file), AI Agent and media handlers. 42 business charge tests passed; the mixed-feature worker-operation regression now covers all ten keys and preserves replay identity.
- A focused real PostgreSQL test passed through repository admission → pending detail → settlement → filtered overview/list/detail for all ten keys. Each recorded 1.300 credits and the aggregate/quota both reached 13.000. This fixture deliberately uses one configured model to isolate feature persistence, supplies synthetic usage evidence and cleans up its own tenant/users/ledger. It does not prove live provider delivery. The retained UI seed was not changed.
- These 206 checks ran sequentially with one Vitest worker, a 2 GiB heap cap, 3 GiB process-tree RSS cap and 6 GiB system RAM reserve. Highest test RSS was 1,195 MiB. Logs: `/tmp/ai-credit-feature-{adapters,workers,ledger,db}.log`.
- The package `check-types` scripts passed for AI (3,303 MiB peak), worker (3,839 MiB), database (989 MiB) and business (2,792 MiB), sequentially under the RAM guard. Heap caps were 3–3.5 GiB; no Builder server or monorepo build was started. The earlier full Builder typecheck limitation still applies.
- Changed-test lint and `git diff --check` passed. Full lint passed invariants, i18n and schema checks, then reported the same 282 existing prototype/worker-package errors and three locale-size warnings. Its first sandboxed attempt could not spawn `git`; the completed retry reached all checks. No live provider request or new browser E2E was performed for this persistence audit; UI code was unchanged.

Personal-only scope follow-up on 2026-12-27:

- Removed the workspace page/tab, navigation and permission-route entry, four workspace session procedures and the workspace public router. The shared service now accepts only personal scope, and the repository no longer has a separate workspace authorization mode. Personal workspace filtering/allocation, charge recording and `getStatus` balance privacy remain intact. CLI/MCP docs and all 21 locale catalogs were updated; prototype plans remain historical references.
- **348 tests passed**: 154 Builder, 24 business, 2 real PostgreSQL integration, 123 CLI and 45 MCP (plus one existing todo). Tests pin the six personal operations, absence of workspace public paths, workspace-token rejection and refusal of removed workspace scopes. PostgreSQL fixtures roll back.
- Database and business package `check-types` passed, peaking at 1,043 and 2,779 MiB respectively. Tests/checks ran sequentially with one Vitest worker and a 6 GiB system RAM reserve. Full Builder typecheck was not repeated after its documented 5 GiB heap failures and remains outstanding.
- **11 account Chrome E2E groups passed on both attempts**, including workspace switching/search/reset, numeric totals, cursor/detail/CSV, feature/fee filters, navigation and mobile layout. Current desktop/mobile screenshots were inspected. The live spec has six account paths and no workspace-report paths. The next check, calling the removed workspace RPC, failed with a connection reset; an independent request timed out. The removed page's live 404 and subsequent member/quota browser groups were therefore not reached. The suite remains failed, not a full E2E pass. Artifacts: `/tmp/ai-credit-personal-e2e` and `/tmp/ai-credit-personal-retry-e2e`. The existing Builder was not restarted.
- Live CLI help from the local spec lists all six account commands, with no collision in this group. Existing unrelated duplicate-command warnings remain. MCP loader/spec tests passed; a new live MCP session was not exercised.
- Targeted lint and `git diff --check` passed. Full `pnpm lint` passed preliminary checks, then reported the same 282 existing prototype/worker-package errors and three locale-size warnings. No reseeding, migration, paid provider call or deployment was performed for this removal.

Commit verification follow-up on 2026-12-27:

- Branch prepared as `feat/personal-ai-credit-usage`. Staged-file lint passed with three existing oversized-locale warnings. All hook checks were retained; a temporary local configuration reduced typecheck concurrency to one.
- The 6 GiB RSS run stopped safely. A final source-only Builder attempt used the repository's `CHECK_TYPES_SKIP_TESTS=1`, a 6 GiB V8 heap, a 7.5 GiB process-tree RSS ceiling and 4.5 GiB system RAM reserve. Six packages passed, but Builder exhausted its heap. Peak aggregate RSS was 6,829 MiB. That attempt did not create a commit; log: `/tmp/ai-credit-commit-final.log`. The user subsequently authorized skipping only the typecheck hook for the next commit and push, retaining staged-file lint and commit-message validation. Full Builder typecheck remains outstanding.
- The RAM guard now tracks descendants across the separate process groups created by Lefthook/Turbo and terminates them on failure. Four guard regression tests passed, including memory accounting and cleanup of a detached descendant. No commit typecheck process remained after the final run.

Remaining verification limits: full monorepo build and full coverage were not run. All browser data are synthetic fixtures against real local services, **not production-data acceptance**.

Translations: all 21 locale catalogs contain the new keys. English, Vietnamese, French, German, Spanish and Italian copy is translated; the remaining catalogs currently use English fallback text for this feature.

## PR #2076 review fixes (2026-12-27)

- Replaced four `NodeList` spreads with `Array.from` to match the Builder's TypeScript libraries. Both retry buttons now use the existing `aiCreditUsage.refresh` translation. Account rail tests render the real balance component inside query/i18n providers with mocked API data; tab tests cover the billing gate, the credit panel and fallback from unavailable tabs.
- **279 focused tests passed**: 38 UI/i18n regressions, 156 Builder API/home/format/OpenAPI tests, 83 business tests and 2 real PostgreSQL report tests. The full Builder `check-types` (including tests, without `CHECK_TYPES_SKIP_TESTS`) and database package `check-types` both passed. This supersedes the earlier outstanding Builder typecheck noted above.
- Changed-file lint, invariant checks, locale validation, migration validation and schema drift passed. Full `pnpm lint` still reports the 282 pre-existing errors in local prototype/worker-package files and three locale-size warnings; those unrelated files were preserved. Full coverage, browser E2E and the monorepo build were not rerun for these fixes.
- The owner-history index is declared in the schema and the generated migration described above. A repeat benchmark on the same temporary fixture confirmed the reduced scans (total/history/workspace-group: 36.13/18.70/76.30 ms before, 0.13/0.06/0.08 ms after). The benchmark used temporary fixture indexes; the local application migration was subsequently applied with explicit user approval as recorded above.

## PR #2076 browser and research follow-up (2026-12-27)

- **16 Chrome assertion groups passed across two runs** against the retained synthetic users and real local PostgreSQL: account report/filters, payer totals, retained transferred/deleted charges, cursor/detail/CSV, pending/free/media semantics, quota independence, home navigation, mobile layout, removed workspace RPC/page 404, member balance privacy, missing quota and negative quota. An ambiguous empty-state locator was corrected in the temporary harness. The next run passed 11 groups before Next dev restarted at its memory threshold after compiling the public spec; the remaining 5 groups passed separately. This is not a single uninterrupted green E2E run or production-data acceptance. Current desktop/mobile screenshots were inspected; the server opened for this check was stopped afterward. Artifacts: `/tmp/pr2076-browser`, `/tmp/pr2076-browser-rest`, `/tmp/pr2076-browser-capture`.
- **74/74 remaining workspace typecheck tasks passed** via `pnpm check-types:cold --filter='!builder'` (14 cache hits, 4,293 MiB peak). Together with the earlier full Builder typecheck, the workspace typecheck scripts are covered without skipping Builder tests.
- Full monorepo testing stopped on one pre-existing local configuration failure: `apps/worker/__tests__/worker-entries.test.ts` detects five removed dev scripts in the user's working-tree `apps/worker/package.json`. The HEAD manifest covers all 17 worker entries and is unchanged by this PR; the local manifest omits sequence consumer/producer/scheduler, trigger and webhook. Those user-owned edits were preserved. Worker completed with 7,736 passing tests, 8 skipped and this one failure.
- Turbo's fail-fast also interrupted Builder, so its full suite was completed separately: **1,837 files and 22,868 tests passed**, 28 skipped, exit 0, 5,453 MiB peak. Across 75 workspace summaries, including Turbo cache and this completed Builder run without double-counting partial Builder output: **66,373 passed, 1 failed, 4,747 skipped, 1 todo**. Full monorepo tests are therefore not green in the current local workspace. Logs: `/tmp/pr2076-full-tests-resume.log`, `/tmp/pr2076-builder-full-tests.log`, `/tmp/pr2076-full-types.log`; aggregate: `/tmp/pr2076-verification-summary.json`.
- Compared with the existing GHL research/prototype, the personal report has the main reporting structure, functional filters, summary, bar/line chart, history/detail and CSV. Remaining UX gaps are the credit/call-count chart metric, time-series grouped by feature (current `By feature` shows categorical totals), weekly buckets, expanded feature breakdown, one-day preset, interactive history sorting and the prototype's compact mobile account rail. A day-by-feature aggregate is needed for the time-series grouping; separate day and feature totals cannot supply it. The personal-only scope, UTC, payer privacy and omission of GHL wallet/rebilling/model diagnostics are deliberate adaptations, not missing features. Detailed comparison and screenshots: `/tmp/pr2076-ghl-review.md`.
- Full local lint retains the previously documented 282 unrelated errors and three locale-size warnings. Full coverage and production build were not run. No new migration, provider call, commit, push or deployment was performed for this follow-up.


Provider visibility follow-up on 2026-12-27:

- 177 focused tests passed: 83 Builder, 91 business and 3 repository tests. Coverage includes ChatbotX/white-label activation, tenant-owner selection with no root fallback, disabled-provider deep links, no balance query when hidden, and existing report API behavior. The page regression failed before the fix. These are mocked service/page/component and SQL-predicate tests, not a new browser or database integration run.
- Database and business package typechecks passed. Full Builder typecheck did not complete: the first run exceeded the 8,000 MiB RSS guard; a second run with a 6 GiB heap exhausted that heap. No Builder typecheck pass is claimed for this change.
- Changed-source lint, invariants, translations and schema checks passed. Full lint still reports 282 errors in the existing prototype files and user-owned Worker package, plus three oversized locale warnings. No migration is required.


Provider visibility build fix on 2026-12-27:

- The home page imported `aiPlatformCredentialService` from the business root, which does not export it. It now uses the existing `@chatbotx.io/business/ai-platform` subpath, matching the AI Platform administration features. The page test mock now follows that actual export boundary; five tests reproduced the missing-export error before the import fix.
- 60 focused Builder tests passed after the fix. An authenticated Chrome smoke test against the existing local Builder returned HTTP 200 for `/?tab=ai-credit`, rendered the home and AI Credit tab, and reported no module/export errors. This uses the existing synthetic local fixture and does not change provider settings. Screenshot/result: `/tmp/ai-credit-export-smoke`.
- Changed-file lint passed. Full lint reached the same 282 unrelated errors and three locale-size warnings. The earlier full Builder typecheck memory limitation remains; the browser result verifies the actual Turbopack page compilation and rendering, not a full-project typecheck.


Provider deactivation:

- AI Platform administration now offers **Deactivate** for the active provider, for both ChatbotX and reseller scopes. A confirmation explains that new AI Platform requests will be unavailable until reactivation. Saved keys, model settings, prices and defaults are retained; the existing **Make active** flow enables the provider again. Previously admitted requests may still finish.
- The action derives scope from the authenticated administrator and uses the existing owner configuration lock plus the displayed configuration version. Stale confirmations are rejected, and the update targets only that owner's selected active provider. This is platform administration, exempt from a workspace public API under invariant 23.
- With no active provider, the account tab and usage follow the visibility gate above on the next page load. Confirmation copy is translated in all 21 locales.


Deactivation verification on 2026-12-27: 139 focused tests passed (57 Builder,
75 business, 6 repository and 1 real PostgreSQL integration test). The database
test creates isolated owners inside a transaction and rolls back; it verifies
active-provider visibility, deactivate/reactivate, preservation of the key,
models, prices and defaults, and isolation from another owner's active provider.
Database and business typechecks passed. The full Builder typecheck, including
tests, also passed with an 8,603 MiB RSS peak under a 9,000 MiB process-tree cap.
This supersedes the earlier memory-blocked Builder checks recorded above.
Changed-file lint and all locale-key/translation, invariant and schema checks
passed; full lint still reports the same 282 unrelated errors and three locale
size warnings. No migration or live-provider configuration change was needed.
