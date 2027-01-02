import {
  type AdAccountDetails,
  type AdsBusinessUseCase,
  type AdsProviderErrorCategory,
  getAccountInsights,
  getAccountRecommendations,
  getAdAccountDetails,
  getAdSetInsights,
  getCampaignInsights,
  getCompleteAdInsights,
  listAccountAdSets,
  listAccountAds,
  listAccountCampaigns,
} from "@chatbotx.io/integration-facebook-ads"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"
import {
  getOrRevalidate,
  SwrBlockedError,
  SwrExpectedFailureError,
} from "../swr-cache"
import type {
  AdPerformanceReportFailure,
  ReportWarning,
  TooLargeReason,
} from "./ad-performance-report-schema"
import { mutationGenerationOf } from "./mutation-generation"
import {
  type CandidateReadOutcome,
  type ReportingSourceRef,
  type ReportingSources,
  type ReportRequestScope,
  readAccountThroughCandidates,
} from "./reporting-sources"
import { type AdsThrottleGate, findAdsThrottleGate } from "./throttle-gate"

const BUILDS_PER_WINDOW = 10
const BUILD_WINDOW_SECONDS = 60
const DETAILS_TTL_SECONDS = 60 * 60
// One entry per account of up to 10k ads; a refresh may page for longer than the default lock wait.
const INVENTORY_TTL_SECONDS = 10 * 60
const INVENTORY_LOCK_WAIT_SECONDS = 60
/** Bump when the inventory read's fields change: an entry cached under the old fields is never read. (2: ads carry `creative.actor_id`. 3: and `creative.id`, `creative.name`.) */
const INVENTORY_FIELDS_VERSION = 3
// Range reach of a stored report: one shared read per account and range for every report and page of the range.
const REACH_TTL_SECONDS = 10 * 60

export type ReadFailure =
  | Exclude<CandidateReadOutcome<unknown>, { status: "ok" }>
  | { status: "tooLarge"; reason: TooLargeReason }

export type ReadResult<T> = { status: "ok"; value: T } | ReadFailure

/** Thrown inside a cached fetch so nothing is cached for a failed or oversized read. */
class ReadFailureError extends SwrExpectedFailureError {
  failure: ReadFailure
  constructor(failure: ReadFailure) {
    super(`Ad report read failed: ${failure.status}`)
    this.failure = failure
  }
}

export type ReadScope = {
  workspaceId: string
  adAccountId: string
  fingerprint: string
  candidates: ReportingSourceRef[]
  requestScope: ReportRequestScope
}

type ReadSpec<T> = {
  businessUseCase: AdsBusinessUseCase
  read: (accessToken: string, shouldStop: () => Promise<boolean>) => Promise<T>
}

export function readThroughCandidates<T>(
  scope: ReadScope,
  spec: ReadSpec<T>,
): Promise<CandidateReadOutcome<T>> {
  return readAccountThroughCandidates({
    adAccountId: scope.adAccountId,
    candidates: scope.candidates,
    businessUseCase: spec.businessUseCase,
    scope: scope.requestScope,
    read: (ctx, shouldStop) => spec.read(ctx.auth.accessToken, shouldStop),
  })
}

/**
 * Same read through the cache (the entry lives exactly as long as it is fresh,
 * so no stale value exists to serve): a gate or a failure is the read's answer,
 * and nothing failed is ever cached. The key carries the account's mutation
 * generation (`mutation-generation.ts`): after one of our status writes the
 * next read goes to Meta, and a read that began before it is never served.
 */
export async function readCached<T>(
  scope: ReadScope,
  spec: ReadSpec<T> & {
    name: string
    ttlSeconds: number
    lockWaitSeconds?: number
    /** Return the failure instead of a value to keep an incomplete read out of the cache. */
    reject?: (value: T) => ReadFailure | null
  },
): Promise<ReadResult<T>> {
  let blockedGate: AdsThrottleGate | null = null
  const generation = await mutationGenerationOf("meta", scope.adAccountId)
  try {
    const value = await getOrRevalidate<T>({
      key: `ads:report:${spec.name}:${scope.workspaceId}:${scope.adAccountId}:${scope.fingerprint}:g${generation}`,
      ttlSeconds: spec.ttlSeconds,
      staleAfterSeconds: spec.ttlSeconds,
      lockWaitSeconds: spec.lockWaitSeconds,
      isBlocked: async () => {
        blockedGate = await findAdsThrottleGate({
          target: {
            kind: "account",
            adAccountId: scope.adAccountId,
            businessUseCase: spec.businessUseCase,
          },
        })
        return blockedGate !== null
      },
      fetch: async () => {
        const outcome = await readThroughCandidates(scope, spec)
        if (outcome.status !== "ok") {
          throw new ReadFailureError(outcome)
        }
        const rejected = spec.reject?.(outcome.value)
        if (rejected) {
          throw new ReadFailureError(rejected)
        }
        return outcome.value
      },
    })
    return { status: "ok", value }
  } catch (err) {
    if (err instanceof ReadFailureError) {
      return err.failure
    }
    if (err instanceof SwrBlockedError && blockedGate) {
      return { status: "blocked", gate: blockedGate }
    }
    throw err
  }
}

const GATE_REASON = {
  account: "accountThrottled",
  app: "appThrottled",
} as const satisfies Record<AdsThrottleGate, string>

const isThrottle = (
  category: AdsProviderErrorCategory,
): category is "accountThrottled" | "appThrottled" =>
  category === "accountThrottled" || category === "appThrottled"

export function failureOf(read: ReadFailure): AdPerformanceReportFailure {
  switch (read.status) {
    // Not connected at all is answered before any read; here the sources exist but none can be used.
    case "noCandidates":
      return { state: "reconnectRequired" }
    case "exhausted":
      return {
        state: read.attempts.every((a) => a.reason === "permissionMissing")
          ? "adAccountNotFound"
          : "reconnectRequired",
      }
    case "blocked":
      // The gate helper does not expose its remaining TTL, so no retryAfterSeconds here.
      return { state: "unavailable", reason: GATE_REASON[read.gate] }
    case "tooLarge":
      return { state: "tooLarge", reason: read.reason }
    case "stopped": {
      logger.warn(
        { err: read.error, category: read.category },
        "Ad performance report read stopped",
      )
      if (read.category === "dataTooLarge") {
        return { state: "tooLarge", reason: "tooMuchData" }
      }
      return {
        state: "unavailable",
        reason: isThrottle(read.category)
          ? read.category
          : "providerUnavailable",
        ...(read.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: read.retryAfterSeconds }),
      }
    }
    default:
      return read satisfies never
  }
}

export const TOO_MANY_ADS: ReadFailure = {
  status: "tooLarge",
  reason: "tooManyAds",
}

const truncatedFailure = (page: { truncated: boolean }): ReadFailure | null =>
  page.truncated ? TOO_MANY_ADS : null

/**
 * A read that is not cached: the insights of a range are read on every build
 * (their result lives in the report's snapshot), through the sources' own
 * throttle gates. Truncated pages are `tooLarge`.
 */
async function readUncached<T extends { truncated: boolean }>(
  scope: ReadScope,
  spec: ReadSpec<T>,
): Promise<ReadResult<T>> {
  const outcome = await readThroughCandidates(scope, spec)
  if (outcome.status !== "ok") {
    return outcome
  }
  return (
    truncatedFailure(outcome.value) ?? {
      status: "ok",
      value: outcome.value,
    }
  )
}

/** One `requestScope` per build, shared by the scopes of all its accounts: a source's credentials are loaded once. */
export function createReadScope(
  input: { workspaceId: string; adAccountId: string },
  sources: ReportingSources,
  requestScope: ReportRequestScope,
): ReadScope {
  return {
    workspaceId: input.workspaceId,
    adAccountId: input.adAccountId,
    fingerprint: sources.sourcesFingerprint,
    candidates: sources.candidatesFor(input.adAccountId),
    requestScope,
  }
}

/** The ad account's name, currency and timezone (cached, shared by every report of the account). */
export const readDetails = (scope: ReadScope) =>
  readCached<AdAccountDetails>(scope, {
    name: "details",
    businessUseCase: "ads_management",
    ttlSeconds: DETAILS_TTL_SECONDS,
    read: (accessToken) => getAdAccountDetails(accessToken, scope.adAccountId),
  })

/** Every ad of the account (cached, shared by every report of the account); more than the bound is `tooLarge`. */
export const readInventory = (scope: ReadScope) =>
  readCached(scope, {
    name: `inventory:v${INVENTORY_FIELDS_VERSION}`,
    businessUseCase: "ads_management",
    ttlSeconds: INVENTORY_TTL_SECONDS,
    lockWaitSeconds: INVENTORY_LOCK_WAIT_SECONDS,
    read: (accessToken, shouldStop) =>
      listAccountAds({
        accessToken,
        adAccountId: scope.adAccountId,
        shouldStop,
      }),
    reject: truncatedFailure,
  })

/** Every campaign of the account, not archived or deleted (cached like the ad inventory); more than the bound is `tooLarge`. */
export const readCampaignEntities = (scope: ReadScope) =>
  readCached(scope, {
    name: "campaigns",
    businessUseCase: "ads_management",
    ttlSeconds: INVENTORY_TTL_SECONDS,
    lockWaitSeconds: INVENTORY_LOCK_WAIT_SECONDS,
    read: (accessToken, shouldStop) =>
      listAccountCampaigns({
        accessToken,
        adAccountId: scope.adAccountId,
        shouldStop,
      }),
    reject: truncatedFailure,
  })

/** Every ad set of the account, not archived or deleted (cached like the ad inventory); more than the bound is `tooLarge`. */
export const readAdSetEntities = (scope: ReadScope) =>
  readCached(scope, {
    name: "adsets",
    businessUseCase: "ads_management",
    ttlSeconds: INVENTORY_TTL_SECONDS,
    lockWaitSeconds: INVENTORY_LOCK_WAIT_SECONDS,
    read: (accessToken, shouldStop) =>
      listAccountAdSets({
        accessToken,
        adAccountId: scope.adAccountId,
        shouldStop,
      }),
    reject: truncatedFailure,
  })

/** Meta's advice for the account (`/act_<id>/recommendations`), cached like the inventory; a cut list keeps what was read. */
export const readRecommendations = (scope: ReadScope) =>
  readCached(scope, {
    name: "recommendations",
    businessUseCase: "ads_management",
    ttlSeconds: INVENTORY_TTL_SECONDS,
    read: (accessToken, shouldStop) =>
      getAccountRecommendations({
        accessToken,
        adAccountId: scope.adAccountId,
        shouldStop,
      }),
  })

type InsightsRange = { from: string; to: string }

/** Every campaign's own insights for the range (its reach and frequency, not its ads' sum); more than the bound is `tooLarge`. */
export const readCampaignInsights = (scope: ReadScope, range: InsightsRange) =>
  readUncached(scope, {
    businessUseCase: "ads_insights",
    read: (accessToken, shouldStop) =>
      getCampaignInsights({
        accessToken,
        adAccountId: scope.adAccountId,
        since: range.from,
        until: range.to,
        shouldStop,
      }),
  })

/** Every ad set's own insights for the range; more than the bound is `tooLarge`. */
export const readAdSetInsights = (scope: ReadScope, range: InsightsRange) =>
  readUncached(scope, {
    businessUseCase: "ads_insights",
    read: (accessToken, shouldStop) =>
      getAdSetInsights({
        accessToken,
        adAccountId: scope.adAccountId,
        since: range.from,
        until: range.to,
        shouldStop,
      }),
  })

/** Every ad's insights for the range; more than the bound is `tooLarge`. */
export const readAdInsights = (
  scope: ReadScope,
  range: { from: string; to: string },
) =>
  readUncached(scope, {
    businessUseCase: "ads_insights",
    read: (accessToken, shouldStop) =>
      getCompleteAdInsights({
        accessToken,
        adAccountId: scope.adAccountId,
        since: range.from,
        until: range.to,
        shouldStop,
      }),
  })

/** An entity's range-unique reach and frequency (never summable from days). */
export type RangeReachRow = { reach: number | null; frequency: number | null }

/**
 * Every ad's reach and frequency over the range, for a report whose delivery
 * numbers are stored: the one number stored days cannot give. Cached and read
 * under the cache's lock, so every report and page of one range shares one
 * Graph read; only the two numbers are kept (not the whole insights row).
 */
export const readAdReach = (scope: ReadScope, range: InsightsRange) =>
  readCached(scope, {
    name: `reach-ads:${range.from}:${range.to}`,
    businessUseCase: "ads_insights",
    ttlSeconds: REACH_TTL_SECONDS,
    lockWaitSeconds: INVENTORY_LOCK_WAIT_SECONDS,
    read: async (accessToken, shouldStop) => {
      const insights = await getCompleteAdInsights({
        accessToken,
        adAccountId: scope.adAccountId,
        since: range.from,
        until: range.to,
        shouldStop,
      })
      return {
        truncated: insights.truncated,
        data: insights.data.map((row) => ({
          adId: row.ad_id,
          reach: row.reach,
          frequency: row.frequency,
        })),
      }
    },
    reject: truncatedFailure,
  })

/** The account's reach and frequency over the range (null: no delivery), cached and shared like {@link readAdReach}. */
export const readAccountReach = (scope: ReadScope, range: InsightsRange) =>
  readCached<RangeReachRow | null>(scope, {
    name: `reach-account:${range.from}:${range.to}`,
    businessUseCase: "ads_insights",
    ttlSeconds: REACH_TTL_SECONDS,
    read: async (accessToken, shouldStop) => {
      const insights = await getAccountInsights({
        accessToken,
        adAccountId: scope.adAccountId,
        since: range.from,
        until: range.to,
        shouldStop,
      })
      const row = insights.data[0]
      return row ? { reach: row.reach, frequency: row.frequency } : null
    },
  })

/**
 * The account-level insights for the range: the live account totals a
 * multi-account report sums, or with `timeIncrement: 1` the spend per day the
 * chart sums per date.
 */
export const readAccountInsights = (
  scope: ReadScope,
  range: { from: string; to: string; timeIncrement?: 1 },
) =>
  readUncached(scope, {
    businessUseCase: "ads_insights",
    read: (accessToken, shouldStop) =>
      getAccountInsights({
        accessToken,
        adAccountId: scope.adAccountId,
        since: range.from,
        until: range.to,
        timeIncrement: range.timeIncrement,
        shouldStop,
      }),
  })

/** The one per-workspace budget of report builds, shared by the ad report and the daily report. */
export const BUILD_RATE_LIMITED: UnavailableFailure = {
  state: "unavailable",
  reason: "rateLimited",
  retryAfterSeconds: BUILD_WINDOW_SECONDS,
}

/** Per-workspace cap on report builds; a store failure lets the build through (the cap is protection, not a dependency). */
export async function isBuildAllowed(workspaceId: string): Promise<boolean> {
  try {
    const count = await distributedStore.incrWithWindow(
      `ads:report:build-rate:${workspaceId}`,
      BUILD_WINDOW_SECONDS,
    )
    return count <= BUILDS_PER_WINDOW
  } catch (err) {
    logger.warn({ err, workspaceId }, "Ad report build rate limit unavailable")
    return true
  }
}

/** A temporary failure; a stale snapshot is served with the one that stopped its rebuild. */
export type UnavailableFailure = Extract<
  AdPerformanceReportFailure,
  { state: "unavailable" }
>

export function warningOf(failure: UnavailableFailure): ReportWarning {
  return {
    code: failure.reason,
    ...(failure.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: failure.retryAfterSeconds }),
  }
}
