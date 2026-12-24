import { customerIdSchema } from "@chatbotx.io/utils/google-click"
import { z } from "zod"
import { rescueGoogleAds } from "../exception"
import {
  adsHeaders,
  type GoogleAdsCredentials,
  googleAdsHttp,
} from "../lib/http-client"
import type {
  GoogleAdsEntityStatus,
  GoogleAdsOperationError,
  GoogleAdsOptimizationScoreUrls,
  GoogleAdsRecommendationScope,
  GoogleAdsRecommendations,
  GoogleAdsReportLevel,
  GoogleAdsStatusMutateResult,
} from "../schemas"
import { searchStream } from "./google-ads"
import { GOOGLE_ADS_LEVEL_ROW_LIMIT } from "./reporting"

// Status writes and advice for campaigns, ad groups and ads (stage 1 PR 7),
// built from the official Google Ads API v25 docs only (read 2026-12-24); docs
// only, not checked on a real account:
// - CampaignService.MutateCampaigns, AdGroupService.MutateAdGroups,
//   AdGroupAdService.MutateAdGroupAds:
//   https://developers.google.com/google-ads/api/reference/rpc/v25/CampaignService/MutateCampaigns
//   https://developers.google.com/google-ads/api/reference/rpc/v25/AdGroupService/MutateAdGroups
//   https://developers.google.com/google-ads/api/reference/rpc/v25/AdGroupAdService/MutateAdGroupAds
//   REST bindings from the v25 protos (`post: "/v25/customers/{customer_id=*}/campaigns:mutate"`,
//   `…/adGroups:mutate`, `…/adGroupAds:mutate`, `body: "*"`):
//   https://github.com/googleapis/googleapis/blob/master/google/ads/googleads/v25/services/campaign_service.proto
// - Request fields `operations[]` (`update` + `update_mask`), `partial_failure`:
//   https://developers.google.com/google-ads/api/reference/rpc/v25/MutateCampaignsRequest
//   https://developers.google.com/google-ads/api/reference/rpc/v25/CampaignOperation
//   A FieldMask is a comma-separated string in JSON: https://protobuf.dev/programming-guides/json/
// - Statuses ENABLED / PAUSED (REMOVED is final):
//   https://developers.google.com/google-ads/api/reference/rpc/v25/CampaignStatusEnum.CampaignStatus
// - Partial failure: `partial_failure_error` is a `google.rpc.Status` whose one
//   detail is a `GoogleAdsFailure`; `location.field_path_elements[0].index` is
//   the operation's 0-based index; a failed operation's result is empty:
//   https://developers.google.com/google-ads/api/docs/best-practices/partial-failures
//   https://developers.google.com/google-ads/api/reference/rpc/v25/MutateCampaignsResponse
// - Quota: every mutate operation is one API operation of the project's day:
//   https://developers.google.com/google-ads/api/docs/best-practices/quotas
// - Recommendations: `recommendation` resource and `metrics.optimization_score_url`
//   (selectable from `campaign`, segmentable by `segments.recommendation_type`):
//   https://developers.google.com/google-ads/api/fields/v25/recommendation
//   https://developers.google.com/google-ads/api/fields/v25/metrics#metrics.optimization_score_url
//   https://developers.google.com/google-ads/api/docs/recommendations

export const GOOGLE_ADS_ENTITY_STATUS = {
  active: "ENABLED",
  paused: "PAUSED",
} as const
/** A campaign or ad group id: an int64 in decimal. */
const NUMERIC_ID = /^\d{1,20}$/
/** An ad's id as the report keys it: `adGroupId~adId` (the AdGroupAd resource id). */
const AD_KEY = /^(\d{1,20})~(\d{1,20})$/

/** Whether `id` has the shape of a Google id at the level (checked before anything is read or sent). */
export function isGoogleAdsEntityId(
  level: GoogleAdsReportLevel,
  id: string,
): boolean {
  return level === "ad" ? AD_KEY.test(id) : NUMERIC_ID.test(id)
}

const requireIds = (level: GoogleAdsReportLevel, ids: readonly string[]) => {
  if (ids.length === 0 || !ids.every((id) => isGoogleAdsEntityId(level, id))) {
    throw new Error("Google Ads entity ids must be numeric (ads: g~a)")
  }
}

const COLLECTION: Record<GoogleAdsReportLevel, string> = {
  campaign: "campaigns",
  adGroup: "adGroups",
  ad: "adGroupAds",
}

const resourceNameOf = (
  customerId: string,
  level: GoogleAdsReportLevel,
  id: string,
): string => `customers/${customerId}/${COLLECTION[level]}/${id}`

/** The GAQL reading the levels' own status for the given ids (one SearchStream, one quota operation). */
function statusQuery(
  level: GoogleAdsReportLevel,
  ids: readonly string[],
): string {
  requireIds(level, ids)
  switch (level) {
    case "campaign":
      return `SELECT campaign.id, campaign.status FROM campaign WHERE campaign.id IN (${ids.join(", ")})`
    case "adGroup":
      return `SELECT ad_group.id, ad_group.status FROM ad_group WHERE ad_group.id IN (${ids.join(", ")})`
    case "ad": {
      const pairs = ids.map((id) => id.split("~") as [string, string])
      const adGroupIds = [...new Set(pairs.map(([group]) => group))]
      const adIds = [...new Set(pairs.map(([, ad]) => ad))]
      // Both lists narrow the read; the exact `adGroupId~adId` pairs are matched by the caller.
      return `SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.status FROM ad_group_ad WHERE ad_group.id IN (${adGroupIds.join(", ")}) AND ad_group_ad.ad.id IN (${adIds.join(", ")})`
    }
    default:
      return level satisfies never
  }
}

/**
 * The objects' own status now (`ENABLED`, `PAUSED`, `REMOVED`, …), by id, in
 * ONE SearchStream on the customer: an id the customer does not have is
 * simply absent. Never a cache.
 */
export const getEntityStatuses = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  input: { level: GoogleAdsReportLevel; ids: readonly string[] },
): Promise<Record<string, string>> => {
  const wanted = new Set(input.ids)
  const results = await searchStream(
    credentials,
    customerId,
    statusQuery(input.level, input.ids),
  )
  const statuses: Record<string, string> = {}
  for (const row of results) {
    const entry = statusEntryOf(input.level, row)
    if (entry && wanted.has(entry.id)) {
      statuses[entry.id] = entry.status
    }
  }
  return statuses
}

type SearchRow = Awaited<ReturnType<typeof searchStream>>[number]

function statusEntryOf(
  level: GoogleAdsReportLevel,
  row: SearchRow,
): { id: string; status: string } | null {
  switch (level) {
    case "campaign":
      return row.campaign
        ? { id: row.campaign.id, status: row.campaign.status ?? "UNKNOWN" }
        : null
    case "adGroup":
      return row.adGroup
        ? { id: row.adGroup.id, status: row.adGroup.status ?? "UNKNOWN" }
        : null
    case "ad":
      return row.adGroup && row.adGroupAd
        ? {
            id: `${row.adGroup.id}~${row.adGroupAd.ad.id}`,
            status: row.adGroupAd.status ?? "UNKNOWN",
          }
        : null
    default:
      return level satisfies never
  }
}

// ── Status mutate ───────────────────────────────────────────────────────────

const operationIndexSchema = z.union([z.number(), z.string()])

/** The JSON of a mutate answer (proto3 JSON, camelCase); tolerant: unknown parts are dropped. */
const mutateResponseSchema = z.object({
  results: z
    .array(z.object({ resourceName: z.string().optional() }).catch({}))
    .default([]),
  partialFailureError: z
    .object({
      details: z
        .array(
          z
            .object({
              errors: z
                .array(
                  z.object({
                    message: z.string().optional().catch(undefined),
                    errorCode: z
                      .record(z.string(), z.unknown())
                      .optional()
                      .catch(undefined),
                    location: z
                      .object({
                        fieldPathElements: z
                          .array(
                            z.object({
                              fieldName: z.string().optional(),
                              index: operationIndexSchema.optional(),
                            }),
                          )
                          .default([]),
                      })
                      .optional()
                      .catch(undefined),
                  }),
                )
                .default([]),
            })
            .catch({ errors: [] }),
        )
        .default([]),
    })
    .optional(),
})

const errorCodeOf = (
  errorCode: Record<string, unknown> | undefined,
): Pick<GoogleAdsOperationError, "category" | "reason"> => {
  for (const [category, value] of Object.entries(errorCode ?? {})) {
    if (typeof value === "string") {
      return { category, reason: value }
    }
  }
  return { category: null, reason: null }
}

/** The operation index an error is about (`operations[i]`), or null when it names none. */
const operationIndexOf = (
  elements: readonly { fieldName?: string; index?: number | string }[],
): number | null => {
  const [first] = elements
  if (first?.fieldName !== "operations" || first.index === undefined) {
    return null
  }
  const index = Number(first.index)
  return Number.isInteger(index) && index >= 0 ? index : null
}

/**
 * Sets the own status of up to 50 objects of one level in ONE mutate request
 * with `partialFailure: true`: the valid operations are carried out, each
 * invalid one answers its error (docs only, not checked on a real account).
 * Each operation is an `update` of `status` alone (`updateMask: "status"`), so
 * nothing else of the object changes and turning a campaign off leaves its
 * ad groups' and ads' own statuses as they are. An error outside the
 * operations (auth, quota, transport) throws: the caller decides whether
 * anything may have changed.
 */
export const mutateEntityStatus = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  input: {
    level: GoogleAdsReportLevel
    ids: readonly string[]
    status: GoogleAdsEntityStatus
  },
): Promise<GoogleAdsStatusMutateResult[]> => {
  const { level, ids, status } = input
  requireIds(level, ids)
  const answer = await rescueGoogleAds(() =>
    googleAdsHttp.post<unknown>(
      `customers/${customerIdSchema.parse(customerId)}/${COLLECTION[level]}:mutate`,
      {
        headers: adsHeaders(credentials),
        json: {
          operations: ids.map((id) => ({
            update: {
              resourceName: resourceNameOf(customerId, level, id),
              status,
            },
            updateMask: "status",
          })),
          partialFailure: true,
        },
      },
    ),
  )
  const parsed = mutateResponseSchema.safeParse(answer)
  if (!parsed.success) {
    // The request reached Google and was answered: nothing proves either way.
    return ids.map((id) => ({ id, kind: "unknown" }))
  }
  const failures = new Map<number, GoogleAdsOperationError>()
  for (const detail of parsed.data.partialFailureError?.details ?? []) {
    for (const error of detail.errors) {
      const index = operationIndexOf(error.location?.fieldPathElements ?? [])
      if (index !== null && !failures.has(index)) {
        failures.set(index, {
          ...errorCodeOf(error.errorCode),
          message: error.message ?? null,
        })
      }
    }
  }
  return ids.map((id, index): GoogleAdsStatusMutateResult => {
    const failure = failures.get(index)
    if (failure) {
      return { id, kind: "failed", error: failure }
    }
    return parsed.data.results[index]?.resourceName
      ? { id, kind: "done" }
      : { id, kind: "unknown" }
  })
}

// ── Recommendations ─────────────────────────────────────────────────────────

/** One more than the bound, so a read that hits it is told from one that just fits. */
const ADVICE_LIMIT = `LIMIT ${GOOGLE_ADS_LEVEL_ROW_LIMIT + 1}`

const recommendationsQuery = (scope: GoogleAdsRecommendationScope): string => {
  const narrowing =
    scope.level === "adGroup"
      ? ` AND recommendation.ad_group IN (${scope.ids
          .map((id) => `'customers/{customerId}/adGroups/${id}'`)
          .join(", ")})`
      : ""
  return `SELECT recommendation.resource_name, recommendation.type, recommendation.campaign, recommendation.campaigns, recommendation.ad_group FROM recommendation WHERE recommendation.dismissed = FALSE${narrowing} ${ADVICE_LIMIT}`
}

const CAMPAIGN_ID = /\/campaigns\/(\d+)$/
const AD_GROUP_ID = /\/adGroups\/(\d+)$/

const idIn = (pattern: RegExp, resourceName: string | undefined) =>
  resourceName?.match(pattern)?.[1] ?? null

/**
 * The customer's recommendations that are not dismissed (filtered in the
 * query), narrowed to the scope where GAQL allows. One SearchStream: one quota
 * operation. `complete: false` when the bound was hit: the list may miss items
 * and must not be shown as the whole answer.
 */
export const getRecommendations = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  scope: GoogleAdsRecommendationScope,
): Promise<GoogleAdsRecommendations> => {
  if (
    scope.level === "adGroup" &&
    !(scope.ids.length > 0 && scope.ids.every((id) => NUMERIC_ID.test(id)))
  ) {
    throw new Error("Google Ads ad group ids must be numeric")
  }
  const results = await searchStream(
    credentials,
    customerId,
    recommendationsQuery(scope).replaceAll("{customerId}", customerId),
  )
  const items = results.flatMap(({ recommendation }) => {
    if (!recommendation?.resourceName) {
      return []
    }
    const campaignIds = [
      recommendation.campaign,
      ...(recommendation.campaigns ?? []),
    ].flatMap((name) => idIn(CAMPAIGN_ID, name) ?? [])
    return [
      {
        resourceName: recommendation.resourceName,
        type: recommendation.type ?? null,
        campaignIds: [...new Set(campaignIds)],
        adGroupId: idIn(AD_GROUP_ID, recommendation.adGroup),
      },
    ]
  })
  return {
    items: items.slice(0, GOOGLE_ADS_LEVEL_ROW_LIMIT),
    complete: results.length <= GOOGLE_ADS_LEVEL_ROW_LIMIT,
  }
}

/**
 * The Google Ads UI link per campaign and recommendation type, for the given
 * campaigns only. One SearchStream: one quota operation. `complete: false`
 * when the bound was hit.
 */
export const getOptimizationScoreUrls = async (
  credentials: GoogleAdsCredentials,
  customerId: string,
  campaignIds: readonly string[],
): Promise<GoogleAdsOptimizationScoreUrls> => {
  if (campaignIds.length === 0) {
    return { urls: {}, complete: true }
  }
  requireIds("campaign", campaignIds)
  const results = await searchStream(
    credentials,
    customerId,
    `SELECT campaign.id, segments.recommendation_type, metrics.optimization_score_url FROM campaign WHERE campaign.status != 'REMOVED' AND campaign.id IN (${campaignIds.join(", ")}) ${ADVICE_LIMIT}`,
  )
  const urls: Record<string, string> = {}
  for (const { campaign, segments, metrics } of results.slice(
    0,
    GOOGLE_ADS_LEVEL_ROW_LIMIT,
  )) {
    const type = segments?.recommendationType
    const url = metrics?.optimizationScoreUrl
    if (campaign && type && url) {
      urls[`${campaign.id}:${type}`] = url
    }
  }
  return { urls, complete: results.length <= GOOGLE_ADS_LEVEL_ROW_LIMIT }
}
