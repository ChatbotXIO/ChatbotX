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
import type { z } from "zod"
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

/** What a status writer reports as it goes (see `AdsStatusWriter`). */
export type AdsStatusWriteHooks = {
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
