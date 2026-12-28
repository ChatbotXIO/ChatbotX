# MAC (Monthly Active Contact) Counting — How It Works

This document explains the business logic behind `contactActiveMonthlyModel` (the
`ContactActiveMonthly` table) and how MAC is counted, gated, and reconciled across
the codebase. Read-only investigation, with the MAC live-counter cold-seed behavior
corrected as noted below.

## Table shape

`packages/database/src/schema/contact-active-monthly.ts:4-19` — table `ContactActiveMonthly`:

```ts
export const contactActiveMonthlyModel = pgTable(
  "ContactActiveMonthly",
  {
    workspaceId: bigintAsString().notNull(),
    contactId: bigintAsString().notNull(),
    contactInboxId: bigintAsString().notNull(),
    periodStart: timestamp(timestampConfig).notNull(),
    inboxId: bigintAsString().notNull(),
    workspaceMacId: bigintAsString().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.periodStart, table.contactInboxId],
    }),
  ],
)
```

- No surrogate `id`, no `createdAt`/`updatedAt` — this is a pure **presence ledger**,
  not an audit log.
- `PRIMARY KEY (workspaceId, periodStart, contactInboxId)` — this is the
  uniqueness/dedup key. **One row per workspace + billing period + contactInbox**,
  not per bare `contactId`.
- **Important nuance:** the key is per `contactInboxId` (channel-specific), not per
  `contactId`. A single human contact who engages via two different channels (two
  different `ContactInbox` rows) within the same billing period produces **two**
  ledger rows and counts as **2** toward the owner's MAC. This is a deliberate design
  choice visible directly in the primary key — not a bug.
- Physical DDL: `packages/database/drizzle/20260604000000_create_mac_tables/migration.sql:22-31`.
  `PARTITION BY RANGE (periodStart)`, partitioned **yearly**.
- No FK constraints in the Drizzle model or migration (denormalized ledger); not
  registered in `packages/database/src/relations/` — all reads use manual `innerJoin`.
  Re-exported (not joined) at `packages/database/src/schema/index.ts:36`.

### Sibling tables

- `packages/database/src/schema/workspace-mac.ts` (`WorkspaceMac`) — per-workspace-
  per-period **rollup counter** (`macCount`), unique on
  `(workspaceId, periodStart, periodEnd)`, FK-cascaded to `Workspace`. Fast-read
  aggregate derived from the ledger.
- `packages/database/src/schema/contact-active-hourly.ts` (`ContactActiveHourly`) —
  separate, finer-grained (hourly, monthly-partitioned) presence table used only for
  ad-hoc "active contacts in a date range" analytics (`countDistinct(contactId)`),
  **not** used for billing.

## Usage month, ledger key and reset

`macUsed`, `monthlyBotMessagesUsed` and `monthlyAiCreditsUsed` (database only, no
Redis counter) count over one **usage month**, restarted for every plan type (monthly, yearly, lifetime, Free, reseller pool). The helpers
are in `packages/analytics/src/lib/mac-period.ts`.

| Owner | Usage month (`usageMonth`) |
|---|---|
| Billing period of 32 days or less, running | the billing period itself |
| The same, ended and no renewal published yet | monthly from `periodEnd` |
| Yearly or lifetime | monthly from `periodStart` |
| No `periodStart` (Free, expired) | monthly from the account creation date |

`UserQuota.monthlyBotMessagesPeriodStart` is the stamp of the month being
counted, for all three counters. A reset is due (`isUsageResetDue`) when the month
starts later than the stamp and either `periodStart` is also later than the
stamp (a new billing period) or the stamped month is over. A row without a stamp
is stamped and keeps its counts.

`eventUsageMonth` answers which month an event counts in (the stamp, or the new
month once a reset is due). The event path, the new-contact claim and the reset
job all use it, so no Redis "floor" is needed.

**Ledger key.** `WorkspaceMac.periodStart` is the start of a usage month:

| Event in | Rows written | `periodEnd` |
|---|---|---|
| Workspace of a root user or the reseller | the owner's month | end of the month |
| Workspace of a sub-account with a billing period | the owner's month and the pool's month (one row when both start together) | the pool row ends where it starts |
| Workspace of an owner without a billing period | none (self-host: the deployment's UTC month) | |

- Each counter sums only the rows whose `periodStart` equals its own month: by
  owner for a user, by tenant plus the reseller's root workspaces for a pool.
- A pool row has `periodEnd = periodStart`, so no "current row" reader
  (`periodEnd > now`) or deletion record counts it. It does not raise the pool's
  live counter; the quota sync does.
- `ensureWorkspaceMac` reuses the row with the same `(workspaceId, periodStart)`,
  so a period ending on day 29-31 does not split into two rows.
- A pool is exact from its first reset after this key shipped: earlier pool rows
  do not exist and `GREATEST` keeps the old count. Returning contacts of
  sub-accounts without a billing period are not counted in the pool.

**Reset.** `userQuotaService.resetUsageMonth` sets `macUsed` (ledger sum of the
new month), `monthlyBotMessagesUsed = 0`, `monthlyAiCreditsUsed = 0` and the stamp
in one `UPDATE` guarded by the old stamp, then writes Redis with a compare-and-set on the old stamp. If the
live stamp differs from the DB later, the DB wins.

## Execution flow

### Path A — brand-new contact (synchronous gate)

Triggered from:
- `apps/builder/src/features/messages/actions/create-webchat-message.action.ts:448`
  (webchat first message from a new guest)
- `apps/worker/src/integration/handlers/received-message.ts:1899`
  (any channel inbound message from a brand-new contact — Messenger, Instagram,
  WhatsApp, Telegram, Zalo, TikTok, Threads, comments, etc., via `detectContactAndConversation`)

Both call `quotaEnforcementService.createNewContactWithMac`
(`packages/business/src/quota-enforcement/service.ts:511`):

1. Resolves the workspace owner and the quota rows to gate (the user row, plus the
   reseller pool row when pooled), then picks an admission strategy
   (`resolveMacAdmissionPreference`, `quota-enforcement/mac-admission.ts`):
   - **`atomic`** (default, every level has a resetting period): one Redis script per
     level (`admitWithinLimit`, pool first) increments the live `mac` counter only if
     it is below the limit. No lock is taken. This is a **soft cap**: a reconcile or
     a lost Redis hash during a burst can let a few in-flight admissions through.
   - **`lock`** (a lifetime or period-less level, or `QUOTA_MAC_ADMISSION=lock`):
     takes a **distributed lock** keyed on the owner/tenant's MAC quota (`lockKeyFor`)
     and checks `dualRemainingSlotsForCtx` inside it.
2. If a level is full, rejects with `{ ok: false, level }` — **no DB rows created
   at all**. On the atomic path any level already admitted is given back.
3. If capacity exists: runs the caller-supplied `create(tx)` (contact/contactInbox/
   conversation inserts) **and**, in the same transaction, calls
   `macTrackingService.claimNewActiveContact`
   (`packages/analytics/src/services/mac-tracking.service.ts:271`), which:
   - Resolves/creates the `WorkspaceMac` rows of the usage months (owner, and
     pool for a sub-account) with `ensureWorkspaceMac`.
   - Inserts into `ContactActiveMonthly` via `upsertMonthlyPresence` with
     `.onConflictDoNothing()` (`mac.repository.ts:134-147`).
   - Inserts a matching row into `ContactActiveHourly` (also `onConflictDoNothing`).
   - Increments `WorkspaceMac.macCount` by the actual number of newly-inserted rows
     (`addWorkspaceMacCount`, `mac.repository.ts:200-232`) — **not** a flat `+1**, so
     a conflicted (already-counted) insert correctly contributes `0`.
4. After the transaction commits, when the contact was counted:
   - atomic: persists `macUsed + 1` for each admitted level
     (`userQuotaService.commitAdmission`); the live counter already holds the slot.
     If the transaction fails or the ledger already counted the contact, the slot
     is given back (`revokeAdmission`, an atomic decrement floored at 0);
   - lock: increments the live and durable counters (`incrementByForCtx`) for the
     owner (and sub-account if pooled).
   Both then bump the workspace MAC display cache (`incrementWorkspaceMacCache`).
5. Also increments the info-only `contacts` metric
   (`packages/business/src/quota-enforcement/service.ts:333`) unconditionally for
   every brand-new contact, independent of MAC period/limit.

### Path B — existing contact re-engaging (async, event-driven, no gate)

1. `saveAndBroadcastMessage` in `apps/worker/src/integration/handlers/received-message.ts:451-461`
   (or the webchat action at `create-webchat-message.action.ts:304`) emits
   `message:received` on every *new* inbound message row.
2. Outbound sends from **template/flow-step handlers only** emit `message:sent`:
   - `apps/worker/src/chat/handlers/send-whatsapp-template.ts:210`
   - `apps/worker/src/chat/handlers/send-messenger-template.ts:237`
   - `apps/worker/src/chat/handlers/send-flow-step.ts:490`

   The plain agent-reply path (`apps/worker/src/chat/handlers/send-message.ts`) does
   **not** emit `message:sent` (only `message:failed`) — a normal human/bot chat
   reply does not drive MAC via the outbound path.
3. `apps/worker/src/events/message/listener.ts:97-104,161-169` routes both events to
   `macTrackingService.trackMessageOut`/`trackMessageIn` (+ Hourly variants).
4. `MacTrackingService.track()` (`packages/analytics/src/services/mac-tracking.service.ts:405`):
   - `filterDuplicateSources` — a **Bloom filter** dedup keyed on
     `mac:dedup:<minuteBucket>` with items `workspaceId:contactInboxId:eventType`,
     TTL ~60-120s past minute end. Absorbs bursts of duplicate events within the same
     minute before they reach the DB (cheap pre-filter, probabilistic, not the source
     of truth).
   - Resolves each workspace's billing context (`getQuotaContextByWorkspaceId`) —
     the owner's period and usage stamp, plus the reseller's for a sub-account —
     via Redis cache (`mac:ctx:v2:ws:<workspaceId>`), falling back to a DB join
     (owner role only).
   - Computes the usage months containing `occurredAt` (`ledgerMonths`, see
     "Usage month, ledger key and reset").
   - In-memory secondary dedup by
     `${workspaceId}|${contactInboxId}|${eventType}|${hourBucket}` (keeps only the
     earliest `occurredAt` per key within the batch).
   - `resolveMacIds` ensures/looks up the `WorkspaceMac` row id for each
     `(workspaceId, periodStart)`.
   - `persistMonthlyRollup` runs in a `db.transaction`: `upsertMonthlyPresence` (the
     actual `ContactActiveMonthly` write, `.onConflictDoNothing()` on the
     `(workspaceId, periodStart, contactInboxId)` primary key) → if any rows were
     newly inserted, `addWorkspaceMacCount` bumps `WorkspaceMac.macCount` by the
     count of new inserts.
   - After commit: `incrementCaches` bumps the workspace MAC Redis cache and
     increments `user-quota-live:<userId>` field `mac` for the owning user(s). The
     live field is cold-seeded from `UserQuota.macUsed` with `hsetnx` before the
     `HINCRBY`, so a cold or evicted Redis field cannot make the live counter — and
     therefore the new-contact gate — start below the durable base. This is a
     **live counter only**, not written back to `UserQuota.macUsed` synchronously
     (reconciled later by the worker cron).

**Why no double-count across paths:** the `ContactActiveMonthly` insert done at
contact-creation time (Path A) is what makes the subsequent `message:received` event
(Path B) for that same brand-new contact a no-op — same primary key, same period,
`onConflictDoNothing` silently drops it.

## Dedup / idempotency layers (four, at different stages)

1. **Bloom filter** (`filterDuplicateSources`, `mac-tracking.service.ts:596-624`) —
   probabilistic, minute-bucketed, per `(workspaceId, contactInboxId, eventType)`.
   Cost-reduction pre-filter only; false negatives are still safe because of layer 3.
2. **In-memory batch collapse** (`track`, lines 439-446) — keeps only one draft row
   per `(workspaceId, contactInboxId, eventType, hourBucket)` per call, picking the
   earliest `occurredAt`.
3. **`ON CONFLICT DO NOTHING` on the `ContactActiveMonthly` primary key**
   `(workspaceId, periodStart, contactInboxId)` — the true, authoritative,
   DB-enforced dedup guarantee. Durable regardless of retries, races, or Bloom filter
   false negatives.
4. **`WorkspaceMac.macCount` increments are keyed off actual `RETURNING` rows** from
   the conflict-aware insert, not a flat increment — the rollup counter can never
   drift ahead of the ledger even under concurrent double-fires.

## Reads / aggregation

1. **Billing/quota enforcement (authoritative "used" value):**
   `packages/analytics/src/repositories/postgres/mac.repository.ts:277-305`
   `countActiveContactsForOwner({ ownerId, billingPeriodStart, cumulative })` —
   `SELECT count(*) FROM "ContactActiveMonthly" INNER JOIN "Workspace" ON ... WHERE
   Workspace.ownerId = :ownerId [AND periodStart = :anchoredStart if not cumulative]`.
   Plain `count()`, not `countDistinct` — consistent with the PK, since each row
   already represents one unique presence.
   Used by `apps/worker/src/schedule/handlers/sync-user-quota.ts:254-273`
   (`reconcileMac`) as the ledger-of-record.

2. **Per-workspace display/dashboard MAC count:**
   `macRepository.getActiveContactCountByWorkspaceId` (`mac.repository.ts:234-260`)
   reads the cached `WorkspaceMac.macCount` (not `ContactActiveMonthly` directly) for
   the period containing "now" — fast rollup read, cached via
   `packages/analytics/src/services/mac-analytics.service.ts:37-48`, Redis key
   `mac:count:ws:<workspaceId>`.
   Exposed over API: `packages/analytics-nextjs/src/routes/mac.ts` →
   `GET /analytics/mac/active-count/workspace`.

3. **Reconcile/repair path:** `macRepository.reconcilePeriod`
   (`mac.repository.ts:325-353`) recomputes `WorkspaceMac.macCount` directly as
   `count(*) FROM "ContactActiveMonthly" WHERE workspaceId = ... AND periodStart = ...`
   and writes it back — used by `macAnalyticsService.reconcilePeriod`, the
   drift-repair tool.

4. **Range analytics (not billing):** `countActiveContactsByWorkspace` reads
   `ContactActiveHourly` (not `ContactActiveMonthly`) with `countDistinct(contactId)`
   over an arbitrary `[from, to]` range — the only `COUNT DISTINCT` usage, on the
   separate hourly table for flexible-range dashboards, not the billing ledger.

## Tenant/workspace scoping

- Every `ContactActiveMonthly` row carries `workspaceId` directly (not derived
  through a join at write time).
- Billing rollup is at the **owner** level, not the workspace level:
  `countActiveContactsForOwner` joins `ContactActiveMonthly.workspaceId = Workspace.id`
  and filters `Workspace.ownerId = :ownerId` — MAC is summed across **every
  workspace the owner (or reseller pool owner) has**, matching `docs/tenancy.md`'s
  reseller-pool model: the owner's `UserQuota` row IS the pool, and a sub-account's
  own resources carry the reseller's `tenantId` so they're automatically included in
  the owner's aggregate.
- `quotaEnforcementService.resolveContext`/`isPooled`
  (`packages/business/src/quota-enforcement/service.ts:65-97`) decides whether MAC
  gating/consumption happens at the user level only (root tenant) or dually at
  user + pool (reseller sub-account) — governs which `UserQuota` row(s) get the
  live-counter increments. The `ContactActiveMonthly` row itself is always scoped to
  the actual `workspaceId`/`contactInboxId`, with the owner resolved via a join at
  read time.

## Worker jobs / queues (BullMQ)

1. **`maintainMacPartitions`**
   (`apps/worker/src/schedule/handlers/maintain-mac-partitions.ts`) — scheduled cron
   that pre-creates future partitions: yearly partitions for `ContactActiveMonthly`
   (current year + 1 ahead) and monthly partitions for `ContactActiveHourly` (current
   month + 2 ahead), plus a `_default` catch-all partition for `ContactActiveHourly`
   as a safety net so an insert can never fail from a missing partition.

2. **`syncUserQuota`** (`apps/worker/src/schedule/handlers/sync-user-quota.ts`) —
   scheduled cron that restarts the monthly counters when due and otherwise
   raises the live counter and `UserQuota.macUsed` to the `WorkspaceMac` sum of
   the stamped month (never lowers them) — the self-healing mechanism against any
   lost Redis `HINCRBY`. Besides users with a live key and active resellers, it
   walks users due for a reset from the database, in pages with a per-run cap.

3. Both are wired as BullMQ scheduled/cron jobs under
   `apps/worker/src/schedule/handlers/`.

4. The message-event listeners (`apps/worker/src/events/message/listener.ts`) run
   inside `apps/worker`'s event-bus consumer (not a distinct BullMQ queue job, but
   the same worker process handling `message:sent`/`message:received` events from
   the internal event bus).

## Key files

| File | Role |
|------|------|
| `packages/database/src/schema/contact-active-monthly.ts` | Table definition (`ContactActiveMonthly`), composite PK |
| `packages/database/src/schema/workspace-mac.ts` | Per-workspace-per-period rollup counter (`WorkspaceMac`) |
| `packages/database/src/schema/contact-active-hourly.ts` | Finer-grained hourly presence table for range analytics |
| `packages/database/drizzle/20260604000000_create_mac_tables/migration.sql` | Physical DDL, yearly partitioning, initial partitions |
| `packages/database/drizzle/20260627120045_add_contact_active_hourly/migration.sql` | Hourly table DDL, monthly partitioning, default partition, backfill |
| `packages/analytics/src/repositories/postgres/mac.repository.ts` | All raw reads/writes: `upsertMonthlyPresence`, `ensureWorkspaceMac`, `addWorkspaceMacCount`, `countActiveContactsForOwner`, `countActiveContactsByWorkspace`, `reconcilePeriod` |
| `packages/analytics/src/services/mac-tracking.service.ts` | Async event-driven tracking (`track`, `trackMessageIn/Out`, Bloom-filter dedup, `claimNewActiveContact(s)` for the synchronous new-contact path) |
| `packages/analytics/src/services/mac-analytics.service.ts` | Cached display reads + `reconcilePeriod` wrapper |
| `packages/analytics/src/lib/mac-period.ts` | `anchoredPeriod` (billing-month math), cache-key/TTL helpers |
| `packages/analytics/src/schemas/mac.ts` | Zod schemas/types for MAC events |
| `packages/analytics-nextjs/src/routes/mac.ts` | Public oRPC route exposing workspace MAC count |
| `packages/business/src/quota-enforcement/service.ts` | `createNewContactWithMac` — the new-contact gate (atomic or lock admission, `mac-admission.ts`) + ledger claim; pool/tenant resolution |
| `packages/business/src/contact/service.ts` | `upsertByIdentifier` — public-API/contact-import new-contact path; creates through `createContactWithoutMac`, not the MAC gate |
| `apps/worker/src/integration/handlers/received-message.ts` | `detectContactAndConversation` — channel inbound-message new-contact path using the gate; also emits `message:received` |
| `apps/builder/src/features/messages/actions/create-webchat-message.action.ts` | Webchat first-message new-contact path using the gate; also emits `message:received` |
| `apps/worker/src/events/message/listener.ts` | Wires `message:sent`/`message:received` to the tracking service |
| `apps/worker/src/chat/handlers/send-whatsapp-template.ts`, `send-messenger-template.ts`, `send-flow-step.ts` | The only outbound emitters of `message:sent` (templates/broadcasts/flow steps — NOT plain agent replies) |
| `apps/worker/src/chat/handlers/send-message.ts` | Regular outbound chat send — does NOT emit `message:sent` |
| `apps/worker/src/schedule/handlers/sync-user-quota.ts` | Cron reconciling live Redis counters + `UserQuota.macUsed` against the `ContactActiveMonthly` ledger |
| `apps/worker/src/schedule/handlers/maintain-mac-partitions.ts` | Cron pre-creating yearly/monthly partitions ahead of data |
| `packages/analytics/__tests__/mac.repository.test.ts` | Unit tests documenting exact upsert/conflict/count behavior |

## Dependencies

- **External:** PostgreSQL (native `RANGE` partitioning), Redis (Bloom filter via
  `@chatbotx.io/redis` `bloomFilter`, distributed cache/lock, live counters), BullMQ
  (scheduled jobs), `date-fns-tz` (timezone-aware hour truncation).
- **Internal:** `@chatbotx.io/database/client|schema|partials`, `@chatbotx.io/redis`
  (`distributedStore`, `bloomFilter`, `cacheConnections`, `distributedLock`),
  `@chatbotx.io/business` (`userQuotaService`, `quotaEnforcementService`,
  `tenantService`), `@chatbotx.io/event-bus` (`emit`), `@chatbotx.io/flow-config`
  (`messageEventTypeSchema`).

## Things worth flagging

- MAC is billed at **owner** granularity across the reseller pool, but the
  dedup/uniqueness key on `ContactActiveMonthly` is per **`contactInboxId`**, not per
  bare `contactId`. A single human contact who engages via two different channels
  (two different `ContactInbox` rows) within the same billing period will produce
  two ledger rows and count as 2 toward the owner's MAC — a deliberate design
  choice, not a bug.
- Not every outbound message counts toward MAC via the async path — only messages
  sent through the WhatsApp-template, Messenger-template, and flow-step handlers
  emit `message:sent`; ordinary agent/bot chat replies through `send-message.ts` do
  not. Inbound messages (`message:received`) are emitted uniformly across all
  inbound channel handlers and the webchat action, so in practice essentially all
  MAC counting derives from inbound activity plus the synchronous new-contact claim,
  with the outbound path acting as a supplementary trigger only for those specific
  outbound flows.
- `UserQuota.macUsed` (the durable billing number) is not written synchronously on
  every async event — it's driven by a Redis `HINCRBY` live counter, cold-seeded
  from `macUsed`, that the `sync-user-quota` cron job reconciles against the
  `WorkspaceMac` rollup of the usage month. The cold seed prevents under-counting
  when Redis is cold; the cron reconcile remains the durable self-heal.
