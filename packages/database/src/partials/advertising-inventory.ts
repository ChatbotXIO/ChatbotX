import z from "zod"

/** The networks whose inventory is synced (`Advertising*.network`). */
export const advertisingNetworks = z.enum(["meta", "google", "tiktok"])
export type AdvertisingNetwork = z.infer<typeof advertisingNetworks>

/**
 * The network-neutral status of a campaign, ad set or ad; the provider's own
 * text is kept next to it (`providerStatus`), so nothing is lost by the map.
 */
export const advertisingEntityStatuses = z.enum([
  "active",
  "paused",
  "inReview",
  "rejected",
  "withIssues",
  "archived",
  "deleted",
  // Ad accounts: it cannot serve now (suspended, punished, pending closure) / it is closed.
  "disabled",
  "closed",
  // Not in the latest complete listing. Absence alone never proves the network deleted it
  // (an archived Meta ad is also absent), so this is never reported as `deleted`.
  "unlisted",
  "other",
])
export type AdvertisingEntityStatus = z.infer<typeof advertisingEntityStatuses>

/**
 * Three states kept apart on purpose (plan §5 PR 1): `deleted` (the network no
 * longer lists the account), `accessLost` (we cannot see it any more, the
 * account may still exist) and `notSelected` (the workspace left it out of its
 * selection). Only `deleted` may tombstone children, and only from a complete read.
 */
export const advertisingAccountLifecycles = z.enum([
  "active",
  "accessLost",
  "notSelected",
  "deleted",
])
export type AdvertisingAccountLifecycle = z.infer<
  typeof advertisingAccountLifecycles
>

/** Where an access path comes from (what authorizes us to read the account). */
export const advertisingAuthorizationKinds = z.enum([
  "facebookAdsWorkspace",
  "messagingAdsConnection",
  "googleAds",
  "tiktokAds",
])
export type AdvertisingAuthorizationKind = z.infer<
  typeof advertisingAuthorizationKinds
>

export const advertisingAccessStatuses = z.enum(["active", "lost"])
export type AdvertisingAccessStatus = z.infer<typeof advertisingAccessStatuses>

/** What a sync-state row syncs. Only `inventory` is used before the insight PRs. */
export const advertisingSyncKinds = z.enum([
  "inventory",
  "insightsDaily",
  "insightsHourly",
  "backfill",
])
export type AdvertisingSyncKind = z.infer<typeof advertisingSyncKinds>

export const advertisingSyncStatuses = z.enum(["idle", "queued", "running"])
export type AdvertisingSyncStatus = z.infer<typeof advertisingSyncStatuses>

/** Coarse reason a sync or discovery failed; never a message, never a token. */
export const advertisingSyncErrorCategories = z.enum([
  "reconnectRequired",
  "notConnected",
  "throttled",
  "transient",
  "permission",
  "tooLarge",
  // Our own request is wrong (e.g. TikTok 40002): trying again never helps.
  "invalidRequest",
  "unknown",
])
export type AdvertisingSyncErrorCategory = z.infer<
  typeof advertisingSyncErrorCategories
>

/** Why a pass was postponed (a closed gate, never a failure). */
export const advertisingSyncWaitReasons = z.enum([
  // Our own request budget for the network has no room now.
  "budget",
  // The network asked us to slow down.
  "providerThrottled",
  // Our budget store (Redis) is unreachable: bulk sync pauses.
  "storeUnavailable",
])
export type AdvertisingSyncWaitReason = z.infer<
  typeof advertisingSyncWaitReasons
>
export const advertisingSyncJobStatuses = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
])
export type AdvertisingSyncJobStatus = z.infer<
  typeof advertisingSyncJobStatuses
>

/**
 * The level a stored insight row describes. Ad level for every network that
 * offers it; Google's hourly numbers stop at the ad group (`adSet`), the
 * finest level its API gives them (`segments.hour` is not selectable on ads).
 */
export const advertisingInsightLevels = z.enum(["ad", "adSet"])
export type AdvertisingInsightLevel = z.infer<typeof advertisingInsightLevels>

export const advertisingInsightGrains = z.enum(["daily", "hourly"])
export type AdvertisingInsightGrain = z.infer<typeof advertisingInsightGrains>

/**
 * Version of the stored metric set. A coverage row belongs to one version; a
 * reader trusts only the rows and the manifest of the version it knows, so a
 * change of what a column means never mixes with older rows.
 */
export const ADVERTISING_INSIGHT_METRIC_SET_VERSION = 1
