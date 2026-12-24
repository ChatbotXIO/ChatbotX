import {
  type GoogleAdsRecommendation,
  type GoogleAdsRecommendationScope,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import type { AdPerformanceReportFailure } from "../ads-analytics/ad-performance-report-schema"
import {
  chargedGoogleRead,
  type GoogleCall,
  googleActionContextOf,
} from "../ads-analytics/google-reporting-access"
import { mutationGenerationOf } from "../ads-analytics/mutation-generation"
import type { AdsRecommendationReader } from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import { getOrRevalidate } from "../swr-cache"
import { resolveGoogleEntities } from "./google-resolve"
import { httpsUrlOnHosts } from "./network-url"
import { ReadFailureError } from "./read-failure"
import { codeOfReportFailure, notSupported } from "./refusal"
import type {
  EntityRecommendation,
  EntityRecommendationsResult,
} from "./schema"

// Google's own advice (stage 1 PR 7), from the official v25 docs (cited in
// `integrations/google-ads/src/apis/entity-management.ts`); docs only, not
// checked on a real account.

/** Read again at most every 10 minutes per account, like Meta's advice; keyed by the account's mutation generation. */
const ADVICE_TTL_SECONDS = 10 * 60

/**
 * `metrics.optimization_score_url` is documented as a page "in the Google Ads
 * web interface"; the docs name no host, so only the Google Ads UI host is
 * shown (docs only, not checked on a real account: another host is dropped,
 * never rendered).
 */
const ALLOWED_HOSTS: ReadonlySet<string> = new Set(["ads.google.com"])

type GoogleAdvice = {
  recommendations: GoogleAdsRecommendation[]
  urls: Record<string, string>
}

/** Narrowed to the requested ad groups where GAQL allows; the cache key says which. */
const scopeOf = (
  level: "campaign" | "adSet",
  ids: readonly string[],
): GoogleAdsRecommendationScope =>
  level === "campaign" ? { level: "campaign" } : { level: "adGroup", ids }

/** Not the whole answer: an incomplete read is never shown as "no advice" nor cached. */
const INCOMPLETE: AdPerformanceReportFailure = {
  state: "tooLarge",
  reason: "tooMuchData",
}

/** The recommendations and their Google Ads UI links: two counted SearchStreams on a miss. */
async function fetchAdvice(
  call: GoogleCall,
  scope: GoogleAdsRecommendationScope,
): Promise<GoogleAdvice> {
  const props = {
    developerToken: call.token.developerToken,
    customerId: call.integration.customerId,
  }
  const recommendations = await chargedGoogleRead({
    ...call,
    read: async () =>
      integrationGoogleAds.runAction("getRecommendations", {
        ctx: await googleActionContextOf(call),
        props: { ...props, scope },
      }),
  })
  if ("failure" in recommendations) {
    throw new ReadFailureError(recommendations.failure)
  }
  if (!recommendations.value.complete) {
    throw new ReadFailureError(INCOMPLETE)
  }
  const { items } = recommendations.value
  const campaignIds = [...new Set(items.flatMap((item) => item.campaignIds))]
  if (campaignIds.length === 0) {
    return { recommendations: items, urls: {} }
  }
  const urls = await chargedGoogleRead({
    ...call,
    read: async () =>
      integrationGoogleAds.runAction("getOptimizationScoreUrls", {
        ctx: await googleActionContextOf(call),
        props: { ...props, campaignIds },
      }),
  })
  if ("failure" in urls) {
    throw new ReadFailureError(urls.failure)
  }
  if (!urls.value.complete) {
    throw new ReadFailureError(INCOMPLETE)
  }
  return { recommendations: items, urls: urls.value.urls }
}

async function readAdvice(
  call: GoogleCall,
  scope: GoogleAdsRecommendationScope,
): Promise<{ value: GoogleAdvice } | { failure: AdPerformanceReportFailure }> {
  const { customerId } = call.integration
  const generation = await mutationGenerationOf("google", customerId)
  const scopeKey =
    scope.level === "campaign"
      ? "account"
      : await sha256Hex(JSON.stringify([...scope.ids].sort()))
  try {
    return {
      value: await getOrRevalidate<GoogleAdvice>({
        key: `ads:google:advice:${call.workspaceId}:${customerId}:${scopeKey}:g${generation}`,
        ttlSeconds: ADVICE_TTL_SECONDS,
        staleAfterSeconds: ADVICE_TTL_SECONDS,
        fetch: () => fetchAdvice(call, scope),
      }),
    }
  } catch (err) {
    if (err instanceof ReadFailureError) {
      return { failure: err.failure }
    }
    logger.warn({ err }, "Google Ads advice unreadable")
    return { failure: { state: "unavailable", reason: "providerUnavailable" } }
  }
}

/** The items naming the object: a campaign by `campaign`/`campaigns`, an ad group by `ad_group`. */
function adviceOf(
  level: "campaign" | "adSet",
  id: string,
  advice: GoogleAdvice,
): EntityRecommendation[] {
  return advice.recommendations
    .filter((item) =>
      level === "campaign"
        ? item.campaignIds.includes(id)
        : item.adGroupId === id,
    )
    .map((item) => {
      const campaignId = level === "campaign" ? id : item.campaignIds[0]
      const raw =
        campaignId && item.type
          ? (advice.urls[`${campaignId}:${item.type}`] ?? null)
          : null
      return {
        type: item.type,
        // Google sends a type and structured details, no sentence of its own.
        body: null,
        liftEstimate: null,
        url: httpsUrlOnHosts(raw, ALLOWED_HOSTS),
        // An ad group item was kept because it names this ad group.
        objectIds: level === "campaign" ? item.campaignIds : [id],
      }
    })
}

/**
 * `ads.getEntityRecommendations` for Google: each id resolved to the
 * workspace's connected account at the level (as for a status change), then
 * the account's recommendations that are not dismissed (filtered in the
 * query; ad group ids narrow it; cached 10 minutes; a read that hit the row
 * bound is `unavailable`, never an empty "ready") narrowed to the items naming that campaign or ad group.
 * Google's recommendations name a campaign, a budget or an ad group, never an
 * ad, so an ad id is `notSupported` without any call. Only what Google sent;
 * nothing is applied.
 */
export const readGoogleRecommendations: AdsRecommendationReader = async (
  input,
) => {
  const { level } = input
  if (level === "ad") {
    return input.ids.map(notSupported)
  }
  const resolution = await resolveGoogleEntities(input)
  const results = new Map<string, EntityRecommendationsResult>()
  for (const [id, refusal] of resolution.refused) {
    results.set(id, {
      id,
      adAccountId: null,
      state: "rejected",
      code: refusal.code,
      recommendations: [],
    })
  }
  const { call } = resolution
  if (call) {
    const adAccountId = call.integration.customerId
    const read = await readAdvice(call, scopeOf(level, resolution.owned))
    for (const id of resolution.owned) {
      results.set(
        id,
        "value" in read
          ? {
              id,
              adAccountId,
              state: "ready",
              recommendations: adviceOf(level, id, read.value),
            }
          : {
              id,
              adAccountId,
              state: "unavailable",
              code: codeOfReportFailure(read.failure).code,
              recommendations: [],
            },
      )
    }
  }
  return input.ids.map(
    (id) =>
      results.get(id) ?? {
        id,
        adAccountId: null,
        state: "unavailable",
        code: "providerUnavailable",
        recommendations: [],
      },
  )
}
