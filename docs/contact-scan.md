# Automatic Customer Scan

Creates ChatbotX contacts from a channel's existing conversation history — the
operator picks a connected inbox and a "scan from" time, and a background job
walks the channel's conversation list newest→oldest, stopping at that time, and
imports every participant who is not already a contact. Ported from v1's
"Quét Khách Hàng Tự Động". Messenger and Instagram (native and via Facebook) today.

The scan also **finds a phone number and an email** in each conversation's messages and fills them into the contact (see "Phone and email" below). A value the contact already has is never replaced.

Entry point: **Contacts → Import ▸ Automatic Customer Scan**.

## Where it lives

| Layer | Path |
|-------|------|
| Channel enum | `packages/utils/src/channel.ts` (`contactScanChannels`, `isContactScanChannel`) |
| Table + repository | **reuses `CoexistSyncRun`** — `packages/database/src/schema/coexist-sync-run.ts`, `.../repositories/coexist-sync-run/repository.ts` |
| Business | `packages/business/src/contact-scan/` (`contactScanService`, `resolveContactScanAvailability`, `contactScanIntegrationRefs`) |
| Queue / cron | `packages/worker-config` (`IntegrationJobAction.contactScan`, `ScheduleJobData.scanContactScans`) |
| Worker | `apps/worker/src/integration/handlers/contact-scan/` (engine, `batch-walk.ts`, adapter registry) + `schedule/handlers/scan-contact-scans.ts` |
| Shared phone/email rule | `packages/business/src/contact/contact-info-discovery.ts` (`readDiscoveryPage`), also used by the Messenger/Instagram coexist history, TikTok personal and Zalo personal |
| Builder | `apps/builder/src/features/contact-scan/` + the Import sub-menu in `contacts/contacts-list-action.tsx` |

## Shared-table model (the key invariant)

A contact scan does **not** get its own table. It is a `CoexistSyncRun` row with
`type = 'contact_scan'`; a coexistence sync is `type = 'coexist'`. The two share
the run lifecycle (claim-with-token, stale-heartbeat takeover, `pickDueRuns`,
`markMaxAttemptsFailed`, chunk budget + continuation) and the `coexistRunStatus`
enum.

**Every existing coexist query that selects rows by anything other than the
primary key `id` MUST filter `type = 'coexist'`, and the scan's own set-queries
filter `type = 'contact_scan'`.** By-`id` methods are safe (the PK is unique
across types). The critical one is `findResumeCeiling`: without the `type`
filter a finished scan would become the next coexist history sync's ceiling and
silently skip newer messages. `packages/database/__tests__/coexist-sync-run-type-scoping.test.ts`
inserts a scan row and asserts every coexist set-query ignores it — a missed
filter fails CI. The scan claim (`claimContactScanRun`) is itself type-scoped,
so a misrouted job can never mutate a coexist row.

Columns added for the scan (NULL/default for coexist rows): `type`,
`scanFromAt` (walk ceiling), `requestedByUserId`, `resumeCursor` (continuation
cursor), `phoneFilledCount` / `emailFilledCount` / `limitedCoverageCount`
(NULL on coexist runs, on scans made before they existed, and on every new
scan until a worker starts it: "did not look", never a fake 0) and `progressCheckpoint` (jsonb, the durable batch below; never
returned by the API, cleared on every terminal write). Two new partial indexes scope the scan's "one active per integration"
uniqueness and the sweeper's due-scan; the existing `_integration_init_uq` was
narrowed with `AND type = 'coexist'`.

## State machine

Statuses reuse `coexistRunStatus`: `init` → `running` → `succeeded`|`partial`|`failed`
(`waiting` is WhatsApp-coexist-only, never used by a scan).

```
schedule()  ── insert type='contact_scan', status='init'  (partial unique index: one active per integration)
   │
scanContactScans cron (1 min, distributedLock)  ── pickDueRuns({ type:'contact_scan' }) ── enqueue contactScan job
   │
runContactScan engine ── claimContactScanRun (mints claimToken) ── walk /conversations DESC
   │   stop at scanFromAt (ceiling); skip above lastSyncedAt (frontier); one 25-conversation batch per page:
   │   store batch → import contacts → read messages for phone/email → commit each conversation → page end
   │   chunk (5 pages or 4 min) → yieldForContinuation (release token, stay 'running') → enqueue next chunk → reclaim
   ├── done          → succeeded | partial (page cap, or some conversations were not fully readable) | failed
   ├── cancelled     → partial + `cancelled` sentinel (operator Cancel, or channel disconnected)
   ├── rate limit / high usage → park (running, no claim) + delayed job; attempts reset to 1
   ├── transient err → retryOrFail: back to 'init' for the sweeper, or failed on the 5th in a row
   └── auth/permission err → failed (currentError sentinel)
```

- **Cancel**: `POST /v1/contact-scans/cancel` (`contactScans.cancel`) and the
  "Cancel scan" button end a live scan as `partial` with the `cancelled`
  sentinel, clear its claim and cursor, and keep the contacts already imported.
  The worker's next write is fenced out, so at most the page in flight finishes.
  It is shown as `cancelled` (one mapping, `resolveContactScanRunStatus`, used by
  the status view and the history list; no new enum value). Nothing running is
  `cancelled: false`, not an error. Disconnecting Messenger or Instagram from the
  inbox cancels the integration's scan in the same transaction (workspace
  teardown ends it too: cancelled for Instagram, failed for Messenger). A cancelled scan still counts
  toward the 24 h cooldown (measured from `createdAt`).
- **Cooldown**: 24 h from `createdAt` before the same inbox can scan again
  (`resolveContactScanAvailability`). ETA shown to the user is `createdAt + 4 h`
  (derived, not stored; unchanged by phone/email discovery).
- **Stuck scan**: never re-opened by the UI; the sweeper re-picks a `running`
  scan whose heartbeat is > 1 h stale and terminalizes it after 5 attempts.
- **Quota**: no gate. Imported contacts bump the info-only `contacts` counter
  after each page (exactly like the CSV import); MAC is not reserved.
- **Permissions**: scheduling and reading status both require an unrestricted
  contacts scope (`requireUnrestrictedContactsScope`) — an assigned-only member
  is denied.

## Phone and email

For every conversation in the window the scan reads the customer's messages and
fills an **empty** phone number or email on the contact. The date the operator
picks filters **conversations by their last activity**, not messages.

- **What is filled.** A contact that was just created, and a contact that
  already existed (for example from a CSV import) with an empty phone or email.
  A value the contact already has is never replaced, and a phone the contact
  once had and a member cleared on purpose is not filled again (the same rule as
  every automatic phone fill, `phoneAutoFillableSql`). The write is the
  fill-if-empty of `contactRepository.enrichIfNullForContactInbox`, which finds
  the contact FROM the conversation's contact inbox in this workspace and inbox,
  and says which fields it really filled.
- **Which messages.** The shared rule (`readDiscoveryPage`): only messages the
  customer wrote; roughly the newest 3 months of each conversation (measured
  from that conversation's own last activity), and up to 10 more pages when
  nothing was found yet. A conversation with nothing left to fill is not read at
  all: one lookup per batch (`contactService.findEnrichableContactInfo`) says
  which conversations still lack a phone or an email.
- **Country.** A local number is read with the workspace's target country
  (`workspace.targetCountry`).
- **Durable batch.** One page of conversations is a *batch*, saved in
  `CoexistSyncRun.progressCheckpoint` before anything is imported: the batch,
  whether its contacts are imported (and each item's contact inbox), and per
  conversation the message cursor, pages read, seen cursors, coverage flag and
  discovery state. A crash, a rate-limit wait, the chunk deadline or a lost claim
  resumes from it without listing the page again; a successful response is
  always consumed, and a wait only delays the NEXT request. A finished
  conversation is ONE transaction (`contactScanService.commitScanItem`): it locks
  the run (still this claim's, still `running`), fills the contact, counts it,
  marks the item done and stores the run-wide request count. A cancelled or
  taken-over run writes nothing.
- **Counts.** `phoneFilledCount` and `emailFilledCount` count the fields THIS run
  filled; `limitedCoverageCount` counts conversations whose messages were not
  fully read. They are shown in the status panel ("Filled in N phone numbers and
  M emails"), the history table (`12 / 3`, `—` when null), and returned by
  `contactScans.getStatus` and `contactScans.list`.
- **Limited coverage.** A conversation is *limited* when the provider returned
  messages without the text it could have given, when its message cursor repeated
  or the 20-page cap left a cursor behind, when the run's request budget was
  used, or when the provider said the thread is gone (Instagram via Facebook, HTTP
  400 code `9000001`, "This Message has been deleted by the user or the business").
  Messenger and Instagram Login have no such answer proven, so a failed read
  there is a run-level error (token, permission, rate limit, transient) as before.
  A scan with any limited conversation ends `partial` with `currentError =
  limitedCoverage` (computed in SQL from the counters at the page end), shown as
  "for some conversations not every older message could be read (the channel did not return them, or the scan's reading limit was reached)".
- **Older scans and the deploy order.** A new scan is created with NULL
  counters, exactly as an older builder creates it, so builder and worker can be
  deployed in either order. The worker that runs the scan turns discovery on
  while the run has not started (no page, no cursor, no checkpoint): one
  claim-fenced write sets the three counters to 0 (`enableContactScanDiscovery`;
  0 rows means the claim was lost and the job is abandoned). A run that already
  walked pages with NULL counters (an older worker started it) keeps the plain
  walk: no batch, no message reads, the earlier page ceiling
  (`CONTACT_SCAN_MAX_PAGES`, 5000 full pages; a discovery scan lists 25 a page
  and uses `CONTACT_SCAN_MAX_DISCOVERY_PAGES`, the same ~2.5M conversations). An
  older worker leaves the counters NULL, so the filled line stays hidden.

  **The one window left.** Workers that still run the old code cannot be
  changed. If a new worker turned discovery on for a run (counters set to 0) and
  then crashes or yields while old workers are still consuming jobs, an old
  worker can claim that run and finish it the plain way. Every chunk of a long
  scan ends with a yield, so the window is open between any two chunks during the
  overlap, not only after a crash. The old worker reads no messages: the filled
  line shows 0 for a scan that did not look, and a run with limited conversations
  already counted ends `succeeded` instead of `partial` with `limitedCoverage`.
  **Deploy instruction:** stop the old workers promptly once the new workers are
  running, so no old worker claims a run a new worker started. Apart from that
  overlap, the order of the builder and the worker deploy does not matter.

**Not covered.** A conversation without a date, or without a participant other
than the page, never enters the window (the same filters as before) and is not
read. WhatsApp is not part of the scan. Instagram's Requests folder is limited to
30 days by Meta. Instagram Login has not been probed against a real account:
a page that gives messages without text counts as limited coverage.

## Adding a channel

1. Add the value to `contactScanChannels` (`packages/utils/src/channel.ts`).
2. Add a `pgEnum` value migration only if a new *channel* enum value is needed
   (the scan reuses the existing `channelType`; usually nothing here).
3. Add the integration lookup entry to `contactScanIntegrationRefs`
   (`packages/business/src/contact-scan/channel-registry.ts`).
4. Add the adapter to `contactScanAdapters`
   (`apps/worker/src/integration/handlers/contact-scan/adapter.ts`) implementing
   `loadContext` / `listPage` / `readMessagePage` / `isConversationUnavailable` / `classifyError` / `readBackoff` for the channel's conversation API (`classifyError` goes through the channel's own `mapToChannelError`). `readMessagePage` returns the conversation's messages as `DiscoveryRow`s (`fromCustomer` = the author is the contact) and says whether it gave everything the provider could (`complete`); `isConversationUnavailable` answers `true` only for a code a real provider response proved to mean "this thread is gone".

The `satisfies Record<ContactScanChannel, …>` on the registry and the adapter map
makes a missing channel a compile error — no other file needs a channel branch.

## Pacing and rate limits

`apps/worker/.../contact-scan/pacing.ts` owns the rhythm (named constants, no
env switch: changing them is a code change and a deploy):

| | Value |
|---|---|
| Conversations per page | 25 (a small batch) |
| Message pages read per conversation | 20 at most; more left over is limited coverage |
| Message requests per run | 20,000 at most; past it the scan keeps importing contacts and ends `partial` |
| Chunk | 5 pages or 4 minutes, whichever comes first; the 4 minutes are checked before EVERY provider request, also in the middle of a conversation |
| Between two pages | 1 second |
| Next chunk | queued 5 seconds later |
| Provider reports a wait | that wait, capped at 30 minutes |
| Rate limited, or usage ≥ 95% | 10 minutes |
| Usage ≥ 85% | 2 minutes |

Every wait is a **delayed job** (`yieldForContinuation` + `integrationQueue.add`
with `delay`), never a sleep in the worker, so a rate-limited scan holds no
worker slot. The scan path no longer uses `withInlineRetry` or
`sleepForUsageThrottle` (coexist keeps them).

- **Units**: Meta's `estimated_time_to_regain_access` is in **minutes**
  (Graph API "Rate Limits"). `estimatedMinutesToMs` in
  `integrations/messenger/src/apis/usage.ts` is the one place that converts it.
- **Neutral signal**: an adapter returns `{ usagePercent, retryAfterMs }` for a
  page and for a failed call (`readBackoff`, read from the error response's
  headers through `getOriginError`); the engine knows no header names or units.
- **Classification** goes through each channel's own `mapToChannelError`: a rate
  limit (`isRateLimited`: category `RATE_LIMITED` or reason `rate_limited`, or a
  bare HTTP 429) waits and retries the same page; network/5xx/timeouts are
  transient; `AUTH_FAILED` and `PERMISSION_DENIED` fail the scan. The code tables
  live in the integrations (`RATE_LIMIT_CODES`); a code with only the reason
  (Instagram `80002`; Instagram via Facebook `32`, `80001`, `80002`) makes the
  scan back off without changing how messages are sent.
- **Error accounting**: `attempts` is the sweeper's pick count, so a running
  claim is 1 and the Nth consecutive failure sees N. A finished page resets it
  to 1 (same write as the heartbeat); so does the release for a rate-limit
  wait (an idle released run must not be failed by the sweeper); a
  transient failure goes through `retryOrFailContactScanRun`, one atomic UPDATE
  that returns the run to `init` or, on the 5th failure in a row, fails it at
  once (it cannot wait for `markMaxAttemptsFailed`).
- **Lost delayed job**: a parked run is `running` with no claim.
  `pickDueRuns({ releasedGraceMs })` (passed only by the scan, 35 minutes, longer
  than the 30-minute maximum wait) takes it back if its job is lost.
- A job that retries the SAME page after a rate limit carries a unique
  `generation` in its job id (`buildContactScanPageJobId`), because BullMQ drops
  an add whose id still exists.
- Separate work, not in this change: coexist's `usage-throttle.ts` and
  `messenger-sync.ts` also read the unit as seconds.
