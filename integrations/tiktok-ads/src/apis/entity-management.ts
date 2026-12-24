import { z } from "zod"
import { getJson, postJson } from "../transport"

/**
 * TikTok Marketing API v1.3 writes and reads behind `ads.updateEntityStatus`
 * and `ads.getEntityRecommendations`: the own on/off switch of a campaign, an
 * ad group (our "ad set") or an ad, and the ad group diagnosis. One call is
 * one request; the caller counts it against the rate limits, never retries a
 * write and decides what a failure means.
 *
 * Sources (read 2026-12-24, through TikTok's docs JSON API):
 * - Update the operation statuses of campaigns (`POST /campaign/status/update/`,
 *   `campaign_ids` 1-20, `operation_status` `ENABLE` / `DISABLE` / `DELETE`):
 *   https://business-api.tiktok.com/portal/docs/update-the-operation-statuses-of-campaigns/v1.3
 * - Update the statuses of ad groups (`POST /adgroup/status/update/`,
 *   `adgroup_ids` 1-20, `allow_partial_success`, `error_list`):
 *   https://business-api.tiktok.com/portal/docs/update-the-statuses-of-ad-groups/v1.3
 * - Update the statuses of ads (`POST /ad/status/update/`, `ad_ids` 1-20):
 *   https://business-api.tiktok.com/portal/docs/update-the-statuses-of-ads/v1.3
 * - Upgraded Smart+ objects have their own endpoints, and the ordinary ones
 *   "cannot be used to create or update" them (Compatibility changes for
 *   Upgraded Smart+ Campaigns; the docs do not say the ordinary status
 *   endpoints refuse them, so they are never sent there):
 *   `POST /smart_plus/campaign/status/update/` (`campaign_ids` 1-20,
 *   `campaign_list` + `error_list`), `/smart_plus/adgroup/status/update/`
 *   (`adgroup_ids` 1-20, `adgroup_list` + `error_list`),
 *   `/smart_plus/ad/status/update/` (`smart_plus_ad_ids` max 20):
 *   https://business-api.tiktok.com/portal/docs/update-the-operation-statuses-of-upgraded-smart-campaigns/v1.3
 *   https://business-api.tiktok.com/portal/docs/update-the-operation-statuses-of-upgraded-smart-ad-groups/v1.3
 *   https://business-api.tiktok.com/portal/docs/update-the-operation-statuses-of-upgraded-smart-ads/v1.3
 * - Get diagnoses for ad groups (`GET /tool/diagnosis/get/`,
 *   `filtering.adgroup_ids` max 20, "your active ad groups", no ad-group-level
 *   Upgraded Smart+ statement): https://business-api.tiktok.com/portal/docs/get-diagnoses-for-ad-groups/v1.3
 * Docs only, not checked on a real account.
 */

/** Every status endpoint takes 1-20 ids. */
export const TIKTOK_STATUS_MAX_IDS = 20

/** `/tool/diagnosis/get/` takes at most 20 ad group ids. */
export const TIKTOK_DIAGNOSIS_MAX_IDS = 20

/** The id filters of the list endpoints used to read statuses back take at most 100. */
const READ_BACK_MAX_IDS = 100

const ENTITY_ID_PATTERN = /^[0-9]{1,24}$/

/**
 * TikTok's ids are decimal numbers (`ad_id`, `campaign_id` ... all "string"
 * in v1.3). Anything else is refused by us before any call.
 */
export const isTiktokAdsEntityId = (id: string): boolean =>
  ENTITY_ID_PATTERN.test(id)

export type TiktokStatusLevel = "campaign" | "adGroup" | "ad"

/** What an object is and so which endpoint its switch goes through. */
export type TiktokStatusTarget = {
  level: TiktokStatusLevel
  /** An Upgraded Smart+ object: its own `/smart_plus/` endpoint. */
  smartPlus: boolean
}

/** The `operation_status` a switch is set to (`DELETE` is never sent). */
export type TiktokOperationStatus = "ENABLE" | "DISABLE"

const STATUS_ENDPOINT = {
  campaign: "campaign/status/update",
  adGroup: "adgroup/status/update",
  ad: "ad/status/update",
} as const satisfies Record<TiktokStatusLevel, string>

const SMART_PLUS_STATUS_ENDPOINT = {
  campaign: "smart_plus/campaign/status/update",
  adGroup: "smart_plus/adgroup/status/update",
  ad: "smart_plus/ad/status/update",
} as const satisfies Record<TiktokStatusLevel, string>

/** The path of a status update, also the name its rate limit is counted under. */
export const tiktokStatusEndpointOf = (target: TiktokStatusTarget): string =>
  target.smartPlus
    ? SMART_PLUS_STATUS_ENDPOINT[target.level]
    : STATUS_ENDPOINT[target.level]

/** The body field holding the ids, per level (the Upgraded Smart+ ad's is `smart_plus_ad_ids`). */
const ID_FIELD = {
  campaign: "campaign_ids",
  adGroup: "adgroup_ids",
  ad: "ad_ids",
} as const satisfies Record<TiktokStatusLevel, string>

const idFieldOf = (target: TiktokStatusTarget): string =>
  target.smartPlus && target.level === "ad"
    ? "smart_plus_ad_ids"
    : ID_FIELD[target.level]

const idSchema = z.union([z.string(), z.number()]).transform(String)
const idList = z.array(idSchema).nullish()

/**
 * One tolerant shape for the six answers: the ids that were changed come as a
 * plain list (ordinary and Upgraded Smart+ ad) or as `campaign_list` /
 * `adgroup_list` (Upgraded Smart+); a failed id comes with `error_list`
 * (ad groups with `allow_partial_success`, Upgraded Smart+ campaigns and ad
 * groups). The error text is dropped: it may name customer data.
 */
const statusAnswerSchema = z.object({
  campaign_ids: idList,
  adgroup_ids: idList,
  ad_ids: idList,
  smart_plus_ad_ids: idList,
  campaign_list: z.array(z.object({ campaign_id: idSchema })).nullish(),
  adgroup_list: z.array(z.object({ adgroup_id: idSchema })).nullish(),
  error_list: z
    .array(
      z.object({
        campaign_id: idSchema.nullish(),
        adgroup_id: idSchema.nullish(),
      }),
    )
    .nullish(),
})

export type TiktokStatusUpdate = {
  /** Ids TikTok lists as changed. */
  updated: string[]
  /** Ids TikTok lists as failed. */
  failed: string[]
}

/**
 * Sets the switch of up to 20 objects of one advertiser in one request.
 * Throws `TiktokAdsException` (an answer with a non-zero `code`: whether
 * anything was changed depends on the code, see `isTiktokAdsSystemError`) or
 * `TiktokAdsTransportError` (the change may have been made). Ids missing from
 * both lists are neither changed nor failed as far as TikTok says: the caller
 * reads them back.
 */
export async function updateTiktokEntityStatus(
  accessToken: string,
  input: {
    advertiserId: string
    target: TiktokStatusTarget
    ids: readonly string[]
    status: TiktokOperationStatus
  },
): Promise<TiktokStatusUpdate> {
  if (input.ids.length === 0 || input.ids.length > TIKTOK_STATUS_MAX_IDS) {
    throw new RangeError(`1 to ${TIKTOK_STATUS_MAX_IDS} ids`)
  }
  const { data } = await postJson({
    endpoint: tiktokStatusEndpointOf(input.target),
    accessToken,
    body: {
      advertiser_id: input.advertiserId,
      [idFieldOf(input.target)]: input.ids,
      operation_status: input.status,
      // Only the ordinary ad group endpoint has it: failures then come back
      // per ad group in `error_list` instead of failing the whole request.
      ...(!input.target.smartPlus && input.target.level === "adGroup"
        ? { allow_partial_success: true }
        : {}),
    },
    dataSchema: statusAnswerSchema,
  })
  return {
    updated: [
      ...(data.campaign_ids ?? []),
      ...(data.adgroup_ids ?? []),
      ...(data.ad_ids ?? []),
      ...(data.smart_plus_ad_ids ?? []),
      ...(data.campaign_list ?? []).map((entry) => entry.campaign_id),
      ...(data.adgroup_list ?? []).map((entry) => entry.adgroup_id),
    ],
    failed: (data.error_list ?? []).flatMap((entry) => {
      const id = entry.campaign_id ?? entry.adgroup_id
      return id ? [id] : []
    }),
  }
}

const statusRowSchema = z.object({
  operation_status: z.string().nullish(),
  secondary_status: z.string().nullish(),
})

/** What a status read returns per object: the switch and the secondary status (where deletion shows). */
export type TiktokObjectStatus = {
  operationStatus: string | null
  secondaryStatus: string | null
}

const statusOf = (row: {
  operation_status?: string | null
  secondary_status?: string | null
}): TiktokObjectStatus => ({
  operationStatus: row.operation_status ?? null,
  secondaryStatus: row.secondary_status ?? null,
})

/**
 * `primary_status` `STATUS_ALL` returns deleted objects too (the default,
 * `STATUS_NOT_DELETE`, leaves them out), so a pre-write read still sees one.
 */
const WITH_DELETED = "STATUS_ALL"

const campaignStatusSchema = statusRowSchema.extend({ campaign_id: idSchema })
const adGroupStatusSchema = statusRowSchema.extend({ adgroup_id: idSchema })
const adStatusSchema = statusRowSchema.extend({ ad_id: idSchema })
const smartPlusAdStatusSchema = statusRowSchema.extend({
  smart_plus_ad_id: idSchema,
})

const listOf = <T extends z.ZodType>(entry: T) =>
  z.object({ list: z.array(entry).default([]) })

/**
 * The own switch (`operation_status`) and `secondary_status` of up to 100
 * objects of one advertiser by id, one page, for the read before a write and
 * the read-back after it. Deleted objects are returned (`STATUS_ALL`): an
 * object can be `ENABLE` and deleted at once (its own delete, or a deleted
 * parent: `AD_STATUS_CAMPAIGN_DELETE`, `STATUS_DELETE` ...), which only the
 * secondary status says (tiktok-business-api-sdk `smart_plus_*_get.yml`; docs
 * only, not checked on a real account). An id TikTok does not return is
 * missing from the map. Reads `/campaign/get/` (it returns Upgraded Smart+ campaigns by default),
 * `/adgroup/get/` (idem), `/ad/get/` by `ad_ids` for an ordinary ad and
 * `/smart_plus/ad/get/` by `smart_plus_ad_ids` for an Upgraded Smart+ ad.
 */
export async function readTiktokOperationStatuses(
  accessToken: string,
  input: {
    advertiserId: string
    target: TiktokStatusTarget
    ids: readonly string[]
  },
): Promise<Map<string, TiktokObjectStatus>> {
  const { advertiserId, target, ids } = input
  if (ids.length === 0 || ids.length > READ_BACK_MAX_IDS) {
    throw new RangeError(`1 to ${READ_BACK_MAX_IDS} ids`)
  }
  const idsToRead = [...ids]
  const entries = await (async (): Promise<[string, TiktokObjectStatus][]> => {
    if (target.level === "campaign") {
      const { data } = await getJson({
        endpoint: "campaign/get",
        accessToken,
        query: {
          advertiser_id: advertiserId,
          fields: ["campaign_id", "operation_status", "secondary_status"],
          filtering: { campaign_ids: idsToRead, primary_status: WITH_DELETED },
          page_size: READ_BACK_MAX_IDS,
        },
        dataSchema: listOf(campaignStatusSchema),
      })
      return data.list.map((row) => [row.campaign_id, statusOf(row)])
    }
    if (target.level === "adGroup") {
      const { data } = await getJson({
        endpoint: "adgroup/get",
        accessToken,
        query: {
          advertiser_id: advertiserId,
          fields: ["adgroup_id", "operation_status", "secondary_status"],
          filtering: { adgroup_ids: idsToRead, primary_status: WITH_DELETED },
          page_size: READ_BACK_MAX_IDS,
        },
        dataSchema: listOf(adGroupStatusSchema),
      })
      return data.list.map((row) => [row.adgroup_id, statusOf(row)])
    }
    if (target.smartPlus) {
      const { data } = await getJson({
        endpoint: "smart_plus/ad/get",
        accessToken,
        query: {
          advertiser_id: advertiserId,
          fields: ["smart_plus_ad_id", "operation_status", "secondary_status"],
          filtering: {
            smart_plus_ad_ids: idsToRead,
            primary_status: WITH_DELETED,
          },
          page_size: READ_BACK_MAX_IDS,
        },
        dataSchema: listOf(smartPlusAdStatusSchema),
      })
      return data.list.map((row) => [row.smart_plus_ad_id, statusOf(row)])
    }
    const { data } = await getJson({
      endpoint: "ad/get",
      accessToken,
      query: {
        advertiser_id: advertiserId,
        fields: ["ad_id", "operation_status", "secondary_status"],
        filtering: { ad_ids: idsToRead, primary_status: WITH_DELETED },
        page_size: READ_BACK_MAX_IDS,
      },
      dataSchema: listOf(adStatusSchema),
    })
    return data.list.map((row) => [row.ad_id, statusOf(row)])
  })()
  return new Map(entries)
}

/** The endpoint a status read-back goes through, the name its rate limit is counted under. */
export const tiktokStatusReadEndpointOf = (
  target: TiktokStatusTarget,
): string => {
  if (target.level === "campaign") {
    return "campaign/get"
  }
  if (target.level === "adGroup") {
    return "adgroup/get"
  }
  return target.smartPlus ? "smart_plus/ad/get" : "ad/get"
}

/** One suggestion of the diagnosis, as TikTok names it. */
export type TiktokDiagnosisSuggestion = {
  /** `creative`, `bid_and_budget` or `event_track`. */
  category: string
  /** `issue_suggestion`, e.g. `SUGGEST_BUDGET`, `NOBGM`, `PIXEL`. */
  issue: string | null
  /** The ad the suggestion is about (creative and bid and budget). */
  adId: string | null
}

export type TiktokAdGroupDiagnosis = {
  adGroupId: string
  suggestions: TiktokDiagnosisSuggestion[]
}

const suggestionItemSchema = z.object({
  issue_suggestion: z.string().nullish(),
  ad_id: idSchema.nullish(),
})

const suggestionGroupSchema = z.object({
  creative: z.array(suggestionItemSchema).nullish(),
  bid_and_budget: z.array(suggestionItemSchema).nullish(),
  event_track: z.array(suggestionItemSchema).nullish(),
})

const diagnosisSchema = z.object({
  results: z
    .array(
      z.object({
        adgroup_id: idSchema,
        diagnosis: z
          .object({
            // Documented as an object array; a single object is accepted too.
            suggestions: z
              .union([z.array(suggestionGroupSchema), suggestionGroupSchema])
              .nullish(),
          })
          .nullish(),
      }),
    )
    .default([]),
})

const CATEGORIES = ["creative", "bid_and_budget", "event_track"] as const

/**
 * `GET /tool/diagnosis/get/`: the diagnosis of up to 20 ad groups. "Ad groups
 * with no suggestions will not be returned" (the caller reads that as an empty
 * list), and only "active ad groups" have one.
 */
export async function getTiktokAdGroupDiagnoses(
  accessToken: string,
  input: { advertiserId: string; adGroupIds: readonly string[] },
): Promise<TiktokAdGroupDiagnosis[]> {
  if (
    input.adGroupIds.length === 0 ||
    input.adGroupIds.length > TIKTOK_DIAGNOSIS_MAX_IDS
  ) {
    throw new RangeError(`1 to ${TIKTOK_DIAGNOSIS_MAX_IDS} ad group ids`)
  }
  const { data } = await getJson({
    endpoint: "tool/diagnosis/get",
    accessToken,
    query: {
      advertiser_id: input.advertiserId,
      filtering: { adgroup_ids: [...input.adGroupIds] },
    },
    dataSchema: diagnosisSchema,
  })
  return data.results.map((result) => {
    const raw = result.diagnosis?.suggestions
    const groups = raw === undefined || raw === null ? [] : [raw].flat()
    return {
      adGroupId: result.adgroup_id,
      suggestions: groups.flatMap((group) =>
        CATEGORIES.flatMap((category) =>
          (group[category] ?? []).map((item) => ({
            category,
            issue: item.issue_suggestion ?? null,
            adId: item.ad_id ?? null,
          })),
        ),
      ),
    }
  })
}
