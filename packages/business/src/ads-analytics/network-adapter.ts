/**
 * The reporting adapter of each ad network: what it supports (columns per
 * level, row actions per level, from `out/plan/ads-api-map.md` §1/§3).
 * Capabilities are the provider's documented support, never a permission and
 * never an implemented button: a UI action also needs a handler and the
 * user's right.
 *
 * Each entry holds what the network does, one function each, the only path
 * the callers take:
 * - `readLevel`: the rows of a level for the attribution report (Meta: per
 *   currency group, the shared ad snapshot plus the level snapshot; Google:
 *   the one connected account, every request counted against the daily
 *   quota; TikTok: every advertiser of the connection, every request counted
 *   against the app's per-minute limits). Their account scopes, failures and
 *   snapshots differ per network, so each entry keeps its own signature.
 * - `updateEntityStatus` / `readRecommendations` (`ads.updateEntityStatus`,
 *   `ads.getEntityRecommendations`): only on a network whose handler exists
 *   (Meta, Google and TikTok today). A network without one refuses every id; its capability
 *   alone never makes a button.
 *
 * Sum filtered children with `sumNetworkMetrics` (reach and frequency null).
 */
import type {
  AdvertisingEntityStatus,
  ContactActivityAdProvider,
} from "@chatbotx.io/database/partials"
import type { AdsChangeModel } from "@chatbotx.io/database/types"
import type { z } from "zod"
import type {
  EntityChange,
  EntityChangeCode,
  EntityChangeField,
  EntityChangeResult,
} from "../ads-entity-management/entity-change-schema"
import type {
  DeleteEntityResult,
  DuplicateEntityCode,
  DuplicateEntityResult,
} from "../ads-entity-management/entity-structure-schema"
import type {
  EntityRecommendationsResult,
  EntityStatusResult,
  GetEntityRecommendationsInput,
  UpdateEntityStatusInput,
} from "../ads-entity-management/schema"
import type { ReadScope } from "./ad-performance-report-reads"
import type {
  AdsBudget,
  AdsLevel,
  adsEntityIssueSchema,
  adsReviewFeedbackSchema,
  ConversionMetrics,
  NetworkMetrics,
  rowStatusSchema,
} from "./ad-performance-report-schema"
import { googleReportingAdapter } from "./google-network-adapter"
import { metaReportingAdapter } from "./meta-network-adapter"
import { tiktokReportingAdapter } from "./tiktok-network-adapter"

export type AdsNetwork = ContactActivityAdProvider

type RowStatus = z.infer<typeof rowStatusSchema>

/** A column a network can fill: a metric of `NetworkMetrics` or `ConversionMetrics`, or entity data. */
export type AdsNetworkColumn =
  | keyof NetworkMetrics
  | keyof ConversionMetrics
  | "budget"
  | "budgetRemaining"
  | "deliveryStatus"
  | "review"

export type AdsColumnCapability = {
  levels: readonly AdsLevel[]
  /** How rows combine: added up, recomputed from sums, or never combined. */
  aggregation: "sum" | "ratio" | "none"
  /** Which total it has: per currency over every network, only with one network chosen, or none. */
  totals: "sameCurrency" | "singleNetwork" | "none"
}

export type AdsRowAction =
  | "status"
  | "rename"
  | "budget"
  | "schedule"
  | "copy"
  | "delete"
  | "preview"

export type AdsCapabilities = {
  columns: Partial<Record<AdsNetworkColumn, AdsColumnCapability>>
  actions: Partial<Record<AdsRowAction, readonly AdsLevel[]>>
}

/** A campaign, ad set or ad as the network lists it; `budget` is its own (null when set elsewhere). */
export type AdsEntity = {
  level: AdsLevel
  id: string
  name: string | null
  campaignId: string | null
  campaignName: string | null
  adSetId: string | null
  adSetName: string | null
  configuredStatus: string | null
  effectiveStatus: string | null
  issues: z.infer<typeof adsEntityIssueSchema>[]
  reviewFeedback: z.infer<typeof adsReviewFeedbackSchema>[]
  budget: AdsBudget | null
  /** Ad sets only: Meta schedules the ad set, never the campaign. */
  schedule: { start: string | null; end: string | null } | null
}

/** The network's own numbers of one entity over a whole range, at the entity's level. */
export type AdsLevelInsight = {
  level: AdsLevel
  id: string
  name: string | null
  campaignId: string | null
  campaignName: string | null
  adSetId: string | null
  adSetName: string | null
  metrics: NetworkMetrics
}

/** An account read: the shared read scope and the account's currency (budgets are in its units). */
export type AdsAccountReadScope = ReadScope & { currency: string }

/** One object's row of a status change, with what was read before it (for the audit, never returned). */
export type AdsStatusWriteRow = EntityStatusResult & {
  before: {
    configuredStatus: string | null
    effectiveStatus: string | null
  } | null
  /** When the read behind `configuredStatus` / `effectiveStatus` began (never later than the read): the fence of the inventory write. Absent when nothing was read. */
  observedAt?: Date
  /** On an `unverified` row: the read-back shows the target, but the send's own answer was lost, so we cannot say our send did it. */
  atTarget?: boolean
}

/** The inventory columns a status write may store (see `advertisingMutationRepository`). */
export type InventoryStatusFields = {
  configuredStatus?: string | null
  effectiveStatus?: string | null
  status?: AdvertisingEntityStatus
  providerStatus?: string | null
}

/** An object about to be sent, resolved to its ad account, with the status read just before. */
export type AdsStatusPreparedRow = {
  id: string
  adAccountId: string
  before: string | null
}

/** A budget the activation guard judged for a switch-on: the writer reads it live again with the object's slot held and refuses when it moved. */
export type CountedBudgetBasis = {
  adAccountKey: string
  level: "campaign" | "adSet"
  key: string
  period: "daily" | "lifetime"
  amount: string
}

/** What a status writer reports as it goes (see `AdsStatusWriter`). */
export type AdsStatusWriteHooks = {
  /** The budgets the activation guard judged (empty for a turn-off): compared with the live ones right before a switch-on is sent. */
  countedBudgets?: readonly CountedBudgetBasis[]
  /** Every object whose budget the activation verdict depends on: checked for budget changes in flight right before a switch-on is sent. */
  watchedBudgetObjects?: readonly string[]
  /**
   * Called once per account, after the live read decided what to send and
   * before the first send. False: the intent could not be stored, nothing may
   * be sent for these objects.
   */
  prepared: (rows: AdsStatusPreparedRow[]) => Promise<boolean>
  settled: (rows: AdsStatusWriteRow[]) => Promise<void>
}

/** What a status read-back finds for one object (recovery, never a send). */
export type AdsStatusReadback =
  | {
      id: string
      adAccountId: string
      state: "found"
      configuredStatus: string | null
      atTarget: boolean
    }
  | { id: string; state: "missing"; adAccountId: string | null }
  | { id: string; state: "failed"; adAccountId: string | null }

type WorkspaceScoped<T> = Omit<T, "network"> & { workspaceId: string }

/**
 * Changes the objects' own switch: every id resolved through the workspace's
 * own accounts first, read back after. `settled` receives each group of rows
 * as soon as it is final (an account's writes done, or ids refused before any
 * write), so they are audited even when a later account throws.
 */
export type AdsStatusWriter = (
  input: WorkspaceScoped<UpdateEntityStatusInput>,
  hooks: AdsStatusWriteHooks,
) => Promise<AdsStatusWriteRow[]>

/**
 * Reads the objects' own switch now, for the recovery job: the same
 * resolution as the writer, one read per account, no send and no slot. An id
 * the network or our access cannot answer for is `failed`.
 */
export type AdsStatusReader = (
  input: WorkspaceScoped<UpdateEntityStatusInput>,
) => Promise<AdsStatusReadback[]>

/** One object as the network shows it now (a live read, never a cache), amounts as exact decimal text in major units of the ad account's currency. */
export type AdsEntityLive = {
  adAccountId: string
  currency: string
  /** Decimals the currency carries (VND 0, USD 2): a longer amount is never rounded. */
  decimals: number
  name: string | null
  /** The object's own on/off switch as the network shows it now (Meta `status`, e.g. `ACTIVE`); null when the network did not say. */
  configuredStatus: string | null
  /** The budget this very object holds (a campaign with a campaign budget, an ad set with its own); null when it has none. */
  budget: {
    period: "daily" | "lifetime"
    amount: string
    remaining: string | null
  } | null
  /** An ad set that holds no budget itself (campaign budget optimization): the campaign's budget, `null` when the campaign holds none either, `unknown` when the campaign could not be read. Always null for other levels and for an object with its own budget. */
  inheritedBudget:
    | { period: "daily" | "lifetime"; amount: string; remaining: string | null }
    | "unknown"
    | null
  /** Campaign only: the cap, null when none. */
  spendCap: string | null
  /** Ad set only: when it starts and ends, as UTC text to the second (`2026-12-30T03:00:00Z`); null when the network did not say or it has no end. */
  schedule: { startAt: string | null; endAt: string | null }
  /** Ad set only: its bid cap or target cost in major units (null when it has none) and the network's strategy word for it (null when the ad set carries none). */
  bid: { amount: string | null; strategy: string | null }
  /** The least a lowered lifetime budget may be (the network's own floor over what is spent); null when not known or not applicable. */
  minimumBudget: string | null
  /** Whole active days left of a lifetime budget (at least 1, from today or its start to its end); null when it is not one or its end is unknown. */
  daysLeft: number | null
  /** What a lifetime budget has spent (budget minus remaining); null when not a lifetime budget or unknown. */
  spent: string | null
  /** When the read began: the fence of the inventory write. */
  observedAt: Date
  /** What this read stores in the inventory (the whole object, one `observedAt`). */
  inventory: Record<string, unknown>
}

export type AdsEntityLiveRead =
  | { state: "ok"; live: AdsEntityLive }
  | { state: "refused"; code: EntityChangeCode; retryAfterSeconds?: number }

/** What the service decides after the live read: nothing to send, a refusal, or the exact change to send. */
export type AdsEntityChangeDecision =
  | {
      kind: "refuse"
      code: EntityChangeCode
      retryAfterSeconds?: number
      /** The field when the live read settled it (a budget's period); else the requested one. */
      field?: EntityChangeField
      before: string | null
    }
  | { kind: "noop"; field: EntityChangeField; before: string | null }
  | {
      kind: "send"
      field: EntityChangeField
      before: string | null
      target: string
    }

export type AdsEntityChangeHooks = {
  /** Called with the live read right before anything is sent: the guard rails and stale check. */
  decide: (live: AdsEntityLive) => Promise<AdsEntityChangeDecision>
  /** Called once after the decision to send and before the send. False: the intent could not be stored, nothing is sent. */
  prepared: (row: {
    adAccountId: string
    field: EntityChangeField
    before: string | null
    target: string
  }) => Promise<boolean>
}

export type AdsEntityChangeRow = Omit<EntityChangeResult, "period"> & {
  /** The field the history row names (a budget says its period). */
  historyField: EntityChangeField
  period?: EntityChangeResult["period"]
  /** The read-back (or live read) the row's values come from; absent when nothing was read. */
  observedAt?: Date
  /** On an `unverified` row: the read-back shows the target but the send's answer was lost. */
  atTarget?: boolean
  /** What the stored read puts in the inventory. */
  inventory?: Record<string, unknown>
}

type EntityChangeScope = {
  workspaceId: string
  level: AdsLevel
  id: string
}

/** Changes one object's name, budget or spend cap: resolved through the workspace's own accounts, read live, decided by the service, intent stored, sent once, read back. Never retried. */
export type AdsEntityChangeWriter = (
  input: EntityChangeScope & { change: EntityChange },
  hooks: AdsEntityChangeHooks,
) => Promise<AdsEntityChangeRow>

/** What a delete or a duplicate reports as it goes. */
export type AdsEntityStructureHooks = {
  /** Called once after the object is resolved to its ad account and before the intent is stored: a refusal sends nothing. */
  decide?: (account: {
    adAccountId: string
  }) => Promise<DuplicateEntityCode | null>
  /** Called once after the decision to send and before the send. False: the intent could not be stored, nothing is sent. `vendorRequestId` is the id of OUR request a network asks for (TikTok's copy): stored with the intent so it survives a lost answer. */
  prepared: (row: {
    adAccountId: string
    vendorRequestId?: string
  }) => Promise<boolean>
}

/** The row of a delete: `deleted` only from the network's own confirmation; `atTarget` on an `unverified` row whose read-back finds the object gone. */
export type AdsEntityDeleteRow = DeleteEntityResult & {
  /** The object's name as read just before the send (the audit, never returned). */
  name: string | null
  observedAt?: Date
  atTarget?: boolean
  /** What the confirmed delete stores in the inventory. */
  inventory?: Record<string, unknown>
}

/** The row of a duplicate (a create-type call: no read can tell a copy of ours from another). */
export type AdsEntityDuplicateRow = DuplicateEntityResult & {
  /** The request id of ours that was sent with the call (history only, never returned). */
  vendorRequestId?: string
}

/** What the reconciliation needs of a change the network accepted and applies later. */
export type AdsAcceptedChange = Pick<
  AdsChangeModel,
  | "workspaceId"
  | "network"
  | "level"
  | "objectKey"
  | "adAccountKey"
  | "field"
  | "target"
  | "effectiveAt"
  | "vendorTaskId"
  | "createdAt"
>

/**
 * Where an accepted change stands now (a read or a task poll, never a send):
 * still waiting, done (`observed`: the value read, or the copy's id), refused
 * for good by the network, or unproven (kept `unknown`, never retried).
 */
export type AdsAcceptedSettlement =
  | { kind: "pending" }
  | { kind: "applied"; observed: string | null }
  | { kind: "rejected"; code: DuplicateEntityCode }
  | { kind: "unknown"; code: DuplicateEntityCode; observed?: string | null }

export type AdsAcceptedReconciler = (
  change: AdsAcceptedChange,
) => Promise<AdsAcceptedSettlement>

/** Deletes one object: resolved through the workspace's own accounts, read live, intent stored, ONE send under the object's slot, never retried; an unknown answer is read back, not sent again. */
export type AdsEntityDeleter = (
  input: EntityChangeScope,
  hooks: AdsEntityStructureHooks,
) => Promise<AdsEntityDeleteRow>

/** Copies one object PAUSED. Create-type: sent once and never retried; an unknown answer stays unknown. */
export type AdsEntityDuplicator = (
  input: EntityChangeScope & { deepCopy: boolean },
  hooks: AdsEntityStructureHooks,
) => Promise<AdsEntityDuplicateRow>

/**
 * Reads one object live (the preview, and the recovery job: never a send).
 * `adAccountId` narrows the read to that one account: an object "not found"
 * then means gone from THAT account, and an account the workspace no longer
 * reaches is `inventoryUnavailable`, never `notFound`.
 */
export type AdsEntityLiveReader = (
  input: EntityChangeScope & { adAccountId?: string },
) => Promise<AdsEntityLiveRead>

/** The network's own advice for the objects, after the same resolution. */
export type AdsRecommendationReader = (
  input: WorkspaceScoped<GetEntityRecommendationsInput>,
) => Promise<EntityRecommendationsResult[]>

export type AdsReportingAdapter<ReadLevel> = {
  network: AdsNetwork
  capabilities: AdsCapabilities
  readLevel: ReadLevel
  updateEntityStatus?: AdsStatusWriter
  readEntityStatuses?: AdsStatusReader
  updateEntity?: AdsEntityChangeWriter
  readEntityLive?: AdsEntityLiveReader
  /** True when `readEntityLive` carries everything the activation guard judges (days left of a lifetime budget, spend): only then is a switch-on judged on a live read instead of the inventory. */
  isLiveReadComplete?: boolean
  deleteEntity?: AdsEntityDeleter
  duplicateEntity?: AdsEntityDuplicator
  /** Whether any of these ad sets has a budget change this network accepted and applies later: the activation guard refuses a switch-on while one is pending (it would judge the old budget). */
  pendingBudgetOf?: (input: {
    workspaceId: string
    ids: readonly string[]
  }) => Promise<"none" | "pending" | "unreadable">
  /** Checks a change this network accepted and applies later (a scheduled budget, a copy task). */
  reconcileAccepted?: AdsAcceptedReconciler
  /** The inventory columns a status read-back may set for this network (only what its inventory reader reads); default: the own switch only. */
  inventoryStatusFields?: (observed: {
    configuredStatus: string | null
    effectiveStatus: string | null
  }) => InventoryStatusFields
  readRecommendations?: AdsRecommendationReader
}

/** One row of a level for the attribution report: entity data, the inherited budget and the network's numbers. */
export type AdsNetworkRow = Omit<AdsEntity, "budget"> & {
  network: AdsNetwork
  adAccountId: string
  currency: string
  status: RowStatus
  /** The campaign's budget when set there, else the ad set's; shown on every row under it, never summed. */
  budget: AdsBudget | null
  /** False when the network returned no insights row in the range: the delivery is 0, the rest null. */
  hadDelivery: boolean
  metrics: NetworkMetrics
}

export const ADS_REPORTING_ADAPTERS = {
  meta: metaReportingAdapter,
  google: googleReportingAdapter,
  tiktok: tiktokReportingAdapter,
  // No reporting API we read: their only numbers are tracking-link cost
  // entries (`ads-attribution/attributed-ads-tracking-links.ts`).
  zalo: null,
  line: null,
  telegram: null,
} as const satisfies Record<AdsNetwork, AdsReportingAdapter<unknown> | null>

/** The adapter of a network, without its read (whose signature is the network's own). */
export const adsAdapterOf = (
  network: AdsNetwork,
): Omit<AdsReportingAdapter<unknown>, "readLevel"> | null =>
  ADS_REPORTING_ADAPTERS[network]
