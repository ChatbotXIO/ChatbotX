import {
  getTiktokAdGroupDiagnoses,
  TIKTOK_DIAGNOSIS_MAX_IDS,
  type TiktokAdGroupDiagnosis,
} from "@chatbotx.io/integration-tiktok-ads"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import type { AdPerformanceReportFailure } from "../ads-analytics/ad-performance-report-schema"
import { mutationGenerationOf } from "../ads-analytics/mutation-generation"
import type { AdsRecommendationReader } from "../ads-analytics/network-adapter"
import {
  chargedTiktokRead,
  type TiktokReportingAccess,
} from "../ads-analytics/tiktok-reporting-access"
import { logger } from "../logger"
import { getOrRevalidate } from "../swr-cache"
import { ReadFailureError } from "./read-failure"
import { codeOfReportFailure, notSupported } from "./refusal"
import type {
  EntityRecommendation,
  EntityRecommendationsResult,
} from "./schema"
import { resolveTiktokEntities } from "./tiktok-resolve"

// TikTok's own advice (stage 1 PR 7), from `GET /tool/diagnosis/get/`, Get
// diagnoses for ad groups v1.3 (cited in
// `integrations/tiktok-ads/src/apis/entity-management.ts`); docs only, not
// checked on a real account.

/** Read again at most every 10 minutes per advertiser and ad groups, like Meta's and Google's advice; keyed by the advertiser's mutation generation. */
const ADVICE_TTL_SECONDS = 10 * 60

/** One counted request for up to 20 ad groups, cached 10 minutes. */
async function readDiagnoses(
  workspaceId: string,
  access: TiktokReportingAccess,
  advertiserId: string,
  adGroupIds: string[],
): Promise<
  { value: TiktokAdGroupDiagnosis[] } | { failure: AdPerformanceReportFailure }
> {
  const generation = await mutationGenerationOf("tiktok", advertiserId)
  const idsHash = await sha256Hex(JSON.stringify([...adGroupIds].sort()))
  try {
    return {
      value: await getOrRevalidate<TiktokAdGroupDiagnosis[]>({
        key: `ads:tiktok:advice:${workspaceId}:${advertiserId}:${idsHash}:g${generation}`,
        ttlSeconds: ADVICE_TTL_SECONDS,
        staleAfterSeconds: ADVICE_TTL_SECONDS,
        fetch: async () => {
          const read = await chargedTiktokRead({
            access,
            advertiserId,
            endpoint: "tool/diagnosis/get",
            read: (token) =>
              getTiktokAdGroupDiagnoses(token, { advertiserId, adGroupIds }),
          })
          if ("failure" in read) {
            throw new ReadFailureError(read.failure)
          }
          return read.value
        },
      }),
    }
  } catch (err) {
    if (err instanceof ReadFailureError) {
      return { failure: err.failure }
    }
    logger.warn({ err, advertiserId }, "TikTok Ads advice unreadable")
    return { failure: { state: "unavailable", reason: "providerUnavailable" } }
  }
}

/**
 * TikTok sends an issue code per suggestion (`NOBGM`, `SUGGEST_BUDGET`,
 * `PIXEL` ...) and structured numbers, no sentence of its own, and the docs
 * name no Ads Manager address for it: the type carries the category and the
 * code, the text and the link are null (a link is only ever rendered when a
 * network documents its host).
 */
const adviceOf = (diagnosis: TiktokAdGroupDiagnosis): EntityRecommendation[] =>
  diagnosis.suggestions.map((suggestion) => ({
    type: suggestion.issue
      ? `${suggestion.category}:${suggestion.issue}`
      : suggestion.category,
    body: null,
    liftEstimate: null,
    url: null,
    objectIds: [
      diagnosis.adGroupId,
      ...(suggestion.adId === null ? [] : [suggestion.adId]),
    ],
  }))

/**
 * `ads.getEntityRecommendations` for TikTok: each id resolved to one of the
 * connection's advertisers at the level (as for a status change), then the
 * ad groups' diagnosis (`/tool/diagnosis/get/`, 20 ad groups a request,
 * cached 10 minutes). TikTok documents the diagnosis for ad groups only, so a
 * campaign or an ad is `notSupported` without any call; an Upgraded Smart+ ad
 * group is `notSupported` too (the docs do not say the diagnosis covers it:
 * safe option, docs only). An ad group TikTok returns nothing for has no
 * suggestion ("Ad groups with no suggestions will not be returned"; only
 * active ad groups are diagnosed). Only what TikTok sent; nothing is applied.
 */
export const readTiktokRecommendations: AdsRecommendationReader = async (
  input,
) => {
  const { level } = input
  if (level !== "adSet") {
    return input.ids.map(notSupported)
  }
  const resolution = await resolveTiktokEntities(input)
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
  const { access } = resolution
  if (access) {
    const byAdvertiser = new Map<string, string[]>()
    for (const entry of resolution.owned) {
      if (entry.smartPlus) {
        results.set(entry.id, notSupported(entry.id))
      } else {
        byAdvertiser.set(entry.advertiserId, [
          ...(byAdvertiser.get(entry.advertiserId) ?? []),
          entry.id,
        ])
      }
    }
    for (const [advertiserId, ids] of byAdvertiser) {
      for (
        let start = 0;
        start < ids.length;
        start += TIKTOK_DIAGNOSIS_MAX_IDS
      ) {
        const part = ids.slice(start, start + TIKTOK_DIAGNOSIS_MAX_IDS)
        const read = await readDiagnoses(
          input.workspaceId,
          access,
          advertiserId,
          part,
        )
        for (const id of part) {
          results.set(
            id,
            "value" in read
              ? {
                  id,
                  adAccountId: advertiserId,
                  state: "ready",
                  recommendations: read.value
                    .filter((diagnosis) => diagnosis.adGroupId === id)
                    .flatMap(adviceOf),
                }
              : {
                  id,
                  adAccountId: advertiserId,
                  state: "unavailable",
                  code: codeOfReportFailure(read.failure).code,
                  recommendations: [],
                },
          )
        }
      }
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
