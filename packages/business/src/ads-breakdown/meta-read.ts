import {
  type FacebookBreakdownInsight,
  getBreakdownInsights,
  type MetaBreakdownDimension,
} from "@chatbotx.io/integration-facebook-ads"
import {
  createReadScope,
  readCached,
} from "../ads-analytics/ad-performance-report-reads"
import {
  createReportRequestScope,
  resolveReportingSources,
} from "../ads-analytics/reporting-sources"
import { codeOfReadFailure } from "../ads-entity-management/meta-resolve"
import {
  chargeMetaPoints,
  META_READ_POINTS,
} from "../ads-entity-management/write-admission"
import { ChatbotXException } from "../errors"
import type {
  BreakdownRow,
  GetBreakdownInput,
  GetBreakdownOutput,
} from "./schema"
import { unavailable } from "./unavailable"

/** How long a breakdown of a range is served from the cache before the network is asked again. */
const BREAKDOWN_TTL_SECONDS = 10 * 60
/** Rows one read keeps: an audience dimension has far fewer (a country list is the longest). */
const BREAKDOWN_MAX_ROWS = 1000

const BARE_ACCOUNT_NUMBER = /^\d+$/
const UNKNOWN_KEY = "unknown"

/** Meta's ids are `act_` plus digits; a bare number is the same account. */
const metaAccountIdOf = (raw: string): string =>
  BARE_ACCOUNT_NUMBER.test(raw) ? `act_${raw}` : raw

type CachedBreakdown = {
  currency: string | null
  rows: BreakdownRow[]
  truncated: boolean
}

const keyOf = (
  dimension: MetaBreakdownDimension,
  row: FacebookBreakdownInsight,
): string => {
  switch (dimension) {
    case "age":
      return row.age ?? UNKNOWN_KEY
    case "gender":
      return row.gender ?? UNKNOWN_KEY
    case "country":
      return row.country ?? UNKNOWN_KEY
    case "device":
      return row.devicePlatform ?? UNKNOWN_KEY
    case "placement":
      return `${row.publisherPlatform ?? UNKNOWN_KEY}/${row.platformPosition ?? UNKNOWN_KEY}`
    default:
      return dimension satisfies never
  }
}

const rowOf = (
  dimension: MetaBreakdownDimension,
  row: FacebookBreakdownInsight,
): BreakdownRow => ({
  key: keyOf(dimension, row),
  spend: row.spend,
  impressions: row.impressions,
  reach: row.reach,
  clicks: row.clicks,
  conversationsStarted: row.conversationsStarted,
  leads: row.leads,
  purchases: row.purchases,
})

/**
 * Meta's audience breakdown of an ad account or of one campaign, ad set or ad.
 * The account is resolved to one of the workspace's own first (never from the
 * cache: a disconnected account is not served), then the read goes through the
 * shared report cache (10 minutes, one refresh at a time per key), the
 * account's connections (token failover, throttle gate) and the points of
 * Meta's window, every physical attempt counted. A read that fails is
 * `unavailable`, never an empty list, and is never cached.
 */
export async function readMetaBreakdown(
  workspaceId: string,
  input: GetBreakdownInput,
): Promise<GetBreakdownOutput> {
  const requested = metaAccountIdOf(input.adAccountId)
  const sources = await resolveReportingSources(workspaceId)
  const account = sources.accounts.find((listed) => listed.id === requested)
  if (!account) {
    if (sources.sources.length === 0) {
      return unavailable(input, "notConnected")
    }
    // A list that could not be read says nothing about the account: an outage is never reported as a missing account.
    if (!sources.accountsComplete || sources.unreadSources.length > 0) {
      return unavailable(input, "providerUnavailable")
    }
    if (sources.unusableSources.length > 0) {
      return unavailable(input, "reconnectRequired")
    }
    throw new ChatbotXException(
      "The ad account is not one of the workspace's accounts",
      "adAccountNotFound",
      404,
    )
  }
  const scope = createReadScope(
    { workspaceId, adAccountId: account.id },
    sources,
    createReportRequestScope(),
  )
  const refusal: { retryAfterSeconds: number | null } = {
    retryAfterSeconds: null,
  }
  const object =
    input.level !== undefined && input.objectId !== undefined
      ? { level: input.level, id: input.objectId }
      : undefined
  const dimension = input.dimension
  const read = await readCached<CachedBreakdown>(scope, {
    name: `breakdown:${input.level ?? "account"}:${input.objectId ?? "all"}:${input.from}:${input.to}:${dimension}`,
    businessUseCase: "ads_insights",
    ttlSeconds: BREAKDOWN_TTL_SECONDS,
    read: async (accessToken, shouldStop) => {
      const page = await getBreakdownInsights({
        accessToken,
        adAccountId: account.id,
        since: input.from,
        until: input.to,
        dimension,
        maxRows: BREAKDOWN_MAX_ROWS,
        shouldStop,
        ...(object ? { object } : {}),
        attempts: {
          onAttempt: async () => {
            const charge = await chargeMetaPoints({
              adAccountId: account.id,
              points: META_READ_POINTS,
              enforce: true,
            })
            if (!charge.allowed) {
              refusal.retryAfterSeconds = charge.retryAfterSeconds
              throw new Error("Ads breakdown read refused")
            }
          },
        },
      })
      return {
        currency: page.data.find((row) => row.currency)?.currency ?? null,
        rows: page.data.map((row) => rowOf(dimension, row)),
        truncated: page.truncated,
      }
    },
  }).catch((err: unknown) => {
    // The refusal of an attempt is thrown from inside the read: it is ours, not a failure of the network.
    if (refusal.retryAfterSeconds !== null) {
      return { status: "refused" as const }
    }
    throw err
  })
  if (read.status === "refused" || refusal.retryAfterSeconds !== null) {
    return unavailable(
      input,
      "throttled",
      refusal.retryAfterSeconds ?? undefined,
    )
  }
  if (read.status !== "ok") {
    const { code, retryAfterSeconds } = codeOfReadFailure(read)
    return unavailable(
      input,
      code === "notConnected" ||
        code === "reconnectRequired" ||
        code === "permissionMissing" ||
        code === "throttled"
        ? code
        : "providerUnavailable",
      retryAfterSeconds,
    )
  }
  const { currency, rows, truncated } = read.value
  return {
    network: input.network,
    dimension: input.dimension,
    currency,
    rows,
    coverage: truncated
      ? { state: "partial", reason: "tooManyRows" }
      : { state: "complete" },
  }
}
