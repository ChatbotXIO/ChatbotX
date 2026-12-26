import type {
  AdvertisingInsightGrain,
  AdvertisingInsightLevel,
  AdvertisingNetwork,
  CredentialType,
} from "@chatbotx.io/database/partials"
import type { InsightMetrics } from "@chatbotx.io/database/repositories"
import type { BulkJobClass } from "../cost-model"
import type { AccountAccess, ReadFailure } from "../types"

/** Account-local calendar days, `YYYY-MM-DD`, both included. */
export type InsightWindow = { from: string; to: string }

/** A metric set with nothing in it: an adapter spreads it and fills what its network sends (NULL is "not sent", never 0). */
export const EMPTY_INSIGHT_METRICS: InsightMetrics = {
  spend: null,
  impressions: null,
  clicksAll: null,
  linkClicks: null,
  messagingConversationsStarted: null,
  newMessagingConversations: null,
  leads: null,
  purchases: null,
  purchaseValue: null,
  comments: null,
  conversions: null,
  conversionsValue: null,
  allConversions: null,
  tiktokDirectMessageConversations: null,
  tiktokMessagingAppConversations: null,
  reach: null,
  frequency: null,
}

/** One entity in one account-local day or hour, exactly as the network reported it. */
export type InsightReadRow = {
  /** The network's key of the entity at the read level (ad key as in the inventory; Google ad group id for `adSet`). */
  entityKey: string
  /** Account-local day, `YYYY-MM-DD`. */
  localDate: string
  /** 0-23 for hourly reads, null for daily. */
  localHour: number | null
  metrics: InsightMetrics
}

export type InsightRead =
  | {
      /** The run was taken over while reading: nothing may be written or settled. */
      outcome: "superseded"
    }
  /** Every page of the window was read to its end. A cut read is `failed` with `tooLarge`, never partial rows. */
  | { outcome: "complete"; rows: InsightReadRow[] }
  | { outcome: "failed"; failure: ReadFailure }

export type ReadInsightsInput = {
  workspaceId: string
  /** The effective credential the workspace reads the network with: the admission budget's key. */
  credentialId: string
  accountKey: string
  currency: string
  /** Validated IANA zone: the days and hours of the window are in it. */
  accountTimezone: string
  /** The access paths we hold for the account. */
  access: AccountAccess[]
  grain: AdvertisingInsightGrain
  level: AdvertisingInsightLevel
  window: InsightWindow
  jobClass: BulkJobClass
  /** Called before every physical request: renews the run's heartbeat and throws `RunSupersededError` when the run was taken over. */
  heartbeat: () => Promise<void>
}

export type AdsInsightsAdapter = {
  network: AdvertisingNetwork
  credentialType: CredentialType
  /** The level hourly rows are read at; null = the network gives no hourly numbers. */
  hourlyLevel: AdvertisingInsightLevel | null
  /** The most days one read may span, per grain (a read of more days is split by the run). */
  maxDaysPerRead: Record<AdvertisingInsightGrain, number>
  /** Days of daily rows a correction pass re-reads (the network's attribution lookback). */
  correctionWindowDays: number
  /**
   * Operations a day the workspace plans insights against on this network
   * (the `insights` class's share of its budget, split among the workspaces
   * of the credential); null = unlimited.
   */
  insightsDailyBudget(
    workspaceId: string,
    activeWorkspaceCount: number,
  ): Promise<number | null>
  readInsights(input: ReadInsightsInput): Promise<InsightRead>
}
