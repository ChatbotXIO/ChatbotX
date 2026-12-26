import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type AdsAttentionDispatchOutcome,
  type AdsAttentionKind,
  type AdsAttentionSource,
  type AdsAttentionState,
  type AdsAttentionSummaryReason,
  type AdsAttentionTransition,
  type AdsAttentionVerdict,
  adsAttentionDispatchOutcomes,
  adsAttentionKinds,
  adsAttentionSources,
  adsAttentionStates,
  adsAttentionSummaryReasons,
  adsAttentionTransitions,
  adsAttentionVerdicts,
} from "../partials/ads-attention"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { advertisingNetwork } from "./advertising-inventory"
import { webhookModel } from "./webhook"
import { workspaceModel } from "./workspace"

/*
 * Stage 2 PR 2: the "Needs attention" list and its transactional outbox (plan
 * `out/plan/ads-stage-2-sync-alerts-plan.md` §5 PR 2). Both are derived data,
 * rebuilt from the networks and our sync state: never copied by templates.
 * Both drain in `workspace-purge/tables.ts` before the inventory.
 */

export const adsAttentionKind = pgEnum(
  "adsAttentionKind",
  adsAttentionKinds.options as [AdsAttentionKind, ...AdsAttentionKind[]],
)
export const adsAttentionState = pgEnum(
  "adsAttentionState",
  adsAttentionStates.options as [AdsAttentionState, ...AdsAttentionState[]],
)
export const adsAttentionTransition = pgEnum(
  "adsAttentionTransition",
  adsAttentionTransitions.options as [
    AdsAttentionTransition,
    ...AdsAttentionTransition[],
  ],
)

export const adsAttentionSource = pgEnum(
  "adsAttentionSource",
  adsAttentionSources.options as [AdsAttentionSource, ...AdsAttentionSource[]],
)

export const adsAttentionVerdict = pgEnum(
  "adsAttentionVerdict",
  adsAttentionVerdicts.options as [
    AdsAttentionVerdict,
    ...AdsAttentionVerdict[],
  ],
)

export const adsAttentionDispatchOutcome = pgEnum(
  "adsAttentionDispatchOutcome",
  adsAttentionDispatchOutcomes.options as [
    AdsAttentionDispatchOutcome,
    ...AdsAttentionDispatchOutcome[],
  ],
)

export const adsAttentionSummaryReason = pgEnum(
  "adsAttentionSummaryReason",
  adsAttentionSummaryReasons.options as [
    AdsAttentionSummaryReason,
    ...AdsAttentionSummaryReason[],
  ],
)

const workspaceColumn = () =>
  bigintAsString()
    .notNull()
    .references(() => workspaceModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    })

/**
 * One thing to fix on an ad account or one of its objects. Keyed by the
 * network's account id, not the inventory row, so an item about a
 * connection (reconnect) or an account the inventory has not stored yet still
 * has a place. `subjectKey` is never null (`account` for the account itself,
 * `<level>:<key>` for an object), so the unique key holds without
 * `NULLS NOT DISTINCT`.
 *
 * Every write happens under the account's gate (`adsAttentionGateRepository`)
 * by the one writer that owns the kind (discovery: account kinds, the
 * inventory run: object kinds and its billing share, the health scanner: sync
 * health), so writes of one item are ordered by the gate. `revision` is
 * allocated under that gate from the account's counter
 * (`AdsAttentionAccount.revision`): monotonic per item even across clock skew;
 * `lastObservedAt` is metadata only, never an ordering rule.
 *
 * `episodeId` changes each time a resolved item opens again: notifications
 * dedupe on it. Resolved rows are deleted 30 days after `resolvedAt`.
 */
export const adsAttentionItemModel = pgTable(
  "AdsAttentionItem",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    network: advertisingNetwork().notNull(),
    // The network's account id (Meta `act_123`, Google customer id, TikTok advertiser id).
    adAccountKey: text().notNull(),
    subjectKey: text().notNull(),
    kind: adsAttentionKind().notNull(),
    state: adsAttentionState().notNull().default("open"),
    episodeId: bigintAsString().notNull(),
    revision: bigint({ mode: "number" }).notNull(),
    // A code that says why (e.g. a Meta `disable_reason`); never a provider message.
    reasonCode: text(),
    openedAt: timestamp(timestampConfig).notNull().defaultNow(),
    lastObservedAt: timestamp(timestampConfig).notNull().defaultNow(),
    resolvedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsAttentionItem_subject_kind_key").on(
      table.workspaceId,
      table.network,
      table.adAccountKey,
      table.subjectKey,
      table.kind,
    ),
    // The open list of a workspace, newest first.
    index("AdsAttentionItem_workspaceId_open_idx")
      .on(table.workspaceId, table.openedAt.desc(), table.id.desc())
      .where(sql`${table.state} = 'open'`),
    // Retention: resolved rows by age.
    index("AdsAttentionItem_resolvedAt_idx")
      .on(table.resolvedAt, table.id)
      .where(sql`${table.state} = 'resolved'`),
    check(
      "AdsAttentionItem_state_resolvedAt_check",
      sql`(${table.state} = 'open') = (${table.resolvedAt} IS NULL)`,
    ),
  ],
)

/**
 * The outbox of attention transitions: written in the same transaction as the
 * change of `AdsAttentionItem`, then turned into `WebhookDelivery` rows by a
 * bounded worker. Its `id` is the stable transition id; `(episodeId,
 * transition)` is unique, so a retried write adds no second row. No foreign
 * key to the item (retention may delete a resolved item before its event is
 * sent); the event carries the ids and kinds it needs.
 *
 * The webhook dispatcher (`ads-attention/webhook-dispatch.ts`) hands one row
 * off in one transaction: it locks the row (`FOR UPDATE SKIP LOCKED`, the
 * lock is the lease), records the deliveries and summary members, and sets
 * `dispatchedAt` and `dispatchOutcome` before commit, so a crash records
 * nothing and a row is never handed off twice. `nextAttemptAt` is when an
 * undispatched row is due (a retry time after a failure, whose code is
 * `lastErrorCode`). Only dispatched rows are deleted, by `dispatchedAt`; an
 * undispatched row waits however long the dispatcher is paused or down.
 *
 * `recipientWebhookIds`: the webhooks whose active `adsAttention` condition
 * selected the transition when it was written, in the same transaction (at
 * most the workspace's 100 webhooks). The dispatcher hands off to that frozen
 * set only, so editing, removing or adding a condition later never changes
 * who receives a recorded transition.
 *
 * `suppressedByEpisodeId`: for a child `rejected`/`deliveryIssue` opening,
 * the episode of the account's open `accountUnavailable`/`reconnect` item
 * when the opening was written (under the gate); such an opening goes into
 * the storm summary, never alone.
 */
export const adsAttentionEventModel = pgTable(
  "AdsAttentionEvent",
  {
    id: bigintAsString()
      .primaryKey()
      .$defaultFn(() => createId()),
    createdAt: timestamp(timestampConfig).notNull().defaultNow(),
    workspaceId: workspaceColumn(),
    attentionItemId: bigintAsString().notNull(),
    episodeId: bigintAsString().notNull(),
    transition: adsAttentionTransition().notNull(),
    network: advertisingNetwork().notNull(),
    adAccountKey: text().notNull(),
    subjectKey: text().notNull(),
    kind: adsAttentionKind().notNull(),
    // The item's revision this transition produced: consumers order by it, never by time.
    itemRevision: bigint({ mode: "number" }).notNull(),
    occurredAt: timestamp(timestampConfig).notNull(),
    // Support evidence of the transition as it was observed: the reason code (an opening's
    // failure reason; null for a resolution) and the writer that observed it.
    reasonCode: text(),
    source: adsAttentionSource().notNull(),
    suppressedByEpisodeId: bigintAsString(),
    // The webhooks whose adsAttention condition selected the transition when it was written (frozen:
    // later condition edits never change who receives it; a webhook since deleted or off is skipped).
    recipientWebhookIds: bigintAsString()
      .array()
      .notNull()
      .default(sql`'{}'::bigint[]`),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp(timestampConfig).notNull().defaultNow(),
    // The last dispatch failure (a code, never a message); cleared by nothing: support evidence.
    lastErrorCode: text(),
    dispatchOutcome: adsAttentionDispatchOutcome(),
    dispatchedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsAttentionEvent_episode_transition_key").on(
      table.episodeId,
      table.transition,
    ),
    // The worker's due scan: only undispatched rows, so the index stays small.
    index("AdsAttentionEvent_due_idx")
      .on(table.nextAttemptAt, table.id)
      .where(sql`${table.dispatchedAt} IS NULL`),
    // Retention: only dispatched rows, by dispatch time (an undispatched row is never deleted).
    index("AdsAttentionEvent_dispatchedAt_idx")
      .on(table.dispatchedAt, table.id)
      .where(sql`${table.dispatchedAt} IS NOT NULL`),
    // The dispatcher's per-workspace due scan (and the loose scan of workspaces with due rows).
    index("AdsAttentionEvent_workspace_due_idx")
      .on(table.workspaceId, table.nextAttemptAt, table.id)
      .where(sql`${table.dispatchedAt} IS NULL`),
    // Workspace purge.
    index("AdsAttentionEvent_workspaceId_idx").on(table.workspaceId),
  ],
)

/**
 * The attention state of one ad account that is not an item, keyed by the
 * network's account id like the items. Account deletion resets its billing
 * shares and health work under the gate; the row and its counters stay, so a
 * recreated account of the same key keeps increasing revisions.
 *
 * - `revision`: the counter every item write, change and read of the account
 *   takes its revision from, incremented under the gate.
 * - Billing has two contributions, each written only by its own writer:
 *   discovery (the account status) and the inventory run (ads waiting for
 *   billing). The `billingWarning` item is failing when either fails, healthy
 *   only when both are healthy, else left as it is.
 * - `healthCheckDueAt`: durable health work. Set (to now, or to the next
 *   deadline: a heartbeat, a queue, a schedule) in the same transaction as the
 *   sync or access change that can alter the account's sync health, and when
 *   changes wait to be applied; the health scanner takes rows past it.
 */
export const adsAttentionAccountModel = pgTable(
  "AdsAttentionAccount",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    network: advertisingNetwork().notNull(),
    adAccountKey: text().notNull(),
    revision: bigint({ mode: "number" }).notNull().default(0),
    // The revision taken when a pass last read the account and stored it (complete or cut):
    // `syncFailing` recovers only when this is newer than the item's own revision.
    lastReadRevision: bigint({ mode: "number" }).notNull().default(0),
    discoveryBillingVerdict: adsAttentionVerdict().notNull().default("unknown"),
    discoveryBillingReasonCode: text(),
    inventoryBillingVerdict: adsAttentionVerdict().notNull().default("unknown"),
    inventoryBillingReasonCode: text(),
    healthCheckDueAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsAttentionAccount_account_key").on(
      table.workspaceId,
      table.network,
      table.adAccountKey,
    ),
    // The health scanner's due scan.
    index("AdsAttentionAccount_healthCheckDueAt_idx")
      .on(table.healthCheckDueAt, table.id)
      .where(sql`${table.healthCheckDueAt} IS NOT NULL`),
  ],
)

/**
 * Object verdicts an inventory pass produced, waiting to be applied to the
 * items: the pass writes them in its own fenced transaction (bounded by the
 * pass it already writes), and they are applied in bounded transactions in
 * `revision` order, so one large account never turns into one huge
 * item/outbox transaction. Only changes are written (a new or different
 * failure, a healthy verdict for a subject that is open or has a pending
 * change); never `unknown`.
 */
export const adsAttentionChangeModel = pgTable(
  "AdsAttentionChange",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    network: advertisingNetwork().notNull(),
    adAccountKey: text().notNull(),
    subjectKey: text().notNull(),
    kind: adsAttentionKind().notNull(),
    verdict: adsAttentionVerdict().notNull(),
    reasonCode: text(),
    revision: bigint({ mode: "number" }).notNull(),
    observedAt: timestamp(timestampConfig).notNull(),
  },
  (table) => [
    // Applying an account's changes in order (also the workspace purge index).
    index("AdsAttentionChange_account_revision_idx").on(
      table.workspaceId,
      table.network,
      table.adAccountKey,
      table.revision,
    ),
    // "Does this subject have a pending change" (the writer's diff).
    index("AdsAttentionChange_subject_idx").on(
      table.workspaceId,
      table.network,
      table.adAccountKey,
      table.subjectKey,
    ),
  ],
)

/**
 * One storm window of one webhook and ad account: the 5-minute window
 * (aligned on the database clock at dispatch) its individual openings were
 * counted in (`individualCount`, at most 20 go out alone) and the summary of
 * the transitions that did not go out alone (`memberCount`, one
 * `AdsAttentionWebhookSummaryMember` each, `counts` by
 * `<kind>:<transition>:<reason>`). After `windowEnd` the dispatcher seals it:
 * a window with members becomes one `attention_summary` delivery (payload
 * kept here, immutable), one without is deleted. A sealed window takes no
 * member: a dispatch that finds it sealed retries in the next window. Kept 30
 * days after it was sealed (however long the dispatcher was paused before),
 * then deleted (members first).
 */
export const adsAttentionWebhookSummaryModel = pgTable(
  "AdsAttentionWebhookSummary",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    webhookId: bigintAsString()
      .notNull()
      .references(() => webhookModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    network: advertisingNetwork().notNull(),
    adAccountKey: text().notNull(),
    windowStart: timestamp(timestampConfig).notNull(),
    windowEnd: timestamp(timestampConfig).notNull(),
    individualCount: integer().notNull().default(0),
    memberCount: integer().notNull().default(0),
    // `<kind>:<transition>:<reason>` -> members, kept with each member insert (the seal reads no member).
    counts: jsonb().$type<Record<string, number>>().notNull().default({}),
    sealedAt: timestamp(timestampConfig),
    payload: jsonb(),
  },
  (table) => [
    // One window per webhook, account and start (also the webhook FK index).
    uniqueIndex("AdsAttentionWebhookSummary_window_key").on(
      table.webhookId,
      table.network,
      table.adAccountKey,
      table.windowStart,
    ),
    // The seal scan: open windows by end.
    index("AdsAttentionWebhookSummary_unsealed_idx")
      .on(table.windowEnd, table.id)
      .where(sql`${table.sealedAt} IS NULL`),
    // Retention: sealed windows by seal time (an unsealed one is never deleted).
    index("AdsAttentionWebhookSummary_sealedAt_idx")
      .on(table.sealedAt, table.id)
      .where(sql`${table.sealedAt} IS NOT NULL`),
    // Workspace purge.
    index("AdsAttentionWebhookSummary_workspaceId_idx").on(table.workspaceId),
  ],
)

/**
 * One attention transition that went into a webhook's summary instead of
 * alone, with the envelope it would have been sent with (immutable; listed by
 * `webhooks.listAttentionSummaryEvents`). `reason`: `parent` (an account-level
 * item hid it), `limit` (over 20 openings in the window) or `opening` (a
 * resolution whose opening was summarized). `(webhookId, episodeId,
 * transition)` is unique: a transition joins one summary once, and a
 * resolution finds how its opening was routed. Deleted with its summary.
 */
export const adsAttentionWebhookSummaryMemberModel = pgTable(
  "AdsAttentionWebhookSummaryMember",
  {
    id: bigintAsString()
      .primaryKey()
      .$defaultFn(() => createId()),
    createdAt: timestamp(timestampConfig).notNull().defaultNow(),
    workspaceId: workspaceColumn(),
    webhookId: bigintAsString().notNull(),
    summaryId: bigintAsString()
      .notNull()
      .references(() => adsAttentionWebhookSummaryModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // The outbox row it came from (no FK: the outbox row is deleted 7 days after dispatch).
    eventId: bigintAsString().notNull(),
    episodeId: bigintAsString().notNull(),
    transition: adsAttentionTransition().notNull(),
    kind: adsAttentionKind().notNull(),
    reason: adsAttentionSummaryReason().notNull(),
    // The parent item's episode that hid this opening (reason `parent`), else null.
    parentEpisodeId: bigintAsString(),
    payload: jsonb().notNull(),
  },
  (table) => [
    uniqueIndex("AdsAttentionWebhookSummaryMember_episode_key").on(
      table.webhookId,
      table.episodeId,
      table.transition,
    ),
    // A summary's members in order (listing, samples; also the summary FK index).
    index("AdsAttentionWebhookSummaryMember_summary_idx").on(
      table.summaryId,
      table.id,
    ),
    // Workspace purge.
    index("AdsAttentionWebhookSummaryMember_workspaceId_idx").on(
      table.workspaceId,
    ),
  ],
)
