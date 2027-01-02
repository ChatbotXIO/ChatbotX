import { z } from "zod"
import {
  ADS_PAGE_LIMIT,
  DEFAULT_API_VERSION,
  REPORTING_MAX_ROWS,
} from "../constants"
import { rescue } from "../exception"
import {
  type BoundedPages,
  fetchAllPages,
  fetchGraphPages,
} from "../lib/graph-pagination"
import {
  facebookAdsGraphClient,
  type GraphAttemptControl,
} from "../lib/http-client"
import {
  ALL_ADS_EFFECTIVE_STATUSES,
  ID_LOOKUP_EFFECTIVE_STATUSES,
  META_STATUS,
} from "../messaging-ads/constants"
import type { CreateAdInput, MetaAd } from "../messaging-ads/types"
import { adReviewFeedbackSchema, issuesInfoSchema } from "./ad-entities"

const AD_FIELDS = "id,name,status,effective_status"
const PARENT_FIELDS = "campaign{id,name},adset{id,name}"
/** The ad's creative: its `id` and `name` (what the ads share) and `actor_id`, the Page that runs it ("The actor ID (Page ID) of this creative"). */
const CREATIVE_IDENTITY_FIELD = "creative{id,name,actor_id}"

const adSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().optional(),
  status: z.string().optional(),
  effective_status: z.string().optional(),
})

const idNameSchema = z.object({ id: z.string(), name: z.string().optional() })

/** `creative` is absent when the field was not asked for or Meta did not return it. */
const creativeSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  actor_id: z.string().optional(),
})

const adWithParentsSchema = adSchema.extend({
  campaign: idNameSchema.optional(),
  adset: idNameSchema.optional(),
  creative: creativeSchema.optional(),
})
type AdWithParents = z.infer<typeof adWithParentsSchema>

/** Meta CREATE endpoints return ONLY `{ id }` — never require name/status here. */
const createResponseSchema = z.object({ id: z.string().trim().min(1) })

/** `POST /act_{adAccount}/ads` — always created PAUSED, referencing an already-created creative. */
export function createAd({
  accessToken,
  adAccountId,
  name,
  adSetId,
  creativeId,
}: CreateAdInput): Promise<MetaAd> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/ads`

  return rescue(endpoint, async () => {
    const response = await facebookAdsGraphClient.postJsonFields<unknown>(
      endpoint,
      {
        access_token: accessToken,
        name,
        adset_id: adSetId,
        creative: { creative_id: creativeId },
        status: META_STATUS.paused,
      },
    )
    return createResponseSchema.parse(response)
  })
}

export function updateAdStatus(input: {
  accessToken: string
  adId: string
  status: (typeof META_STATUS)[keyof typeof META_STATUS]
}): Promise<void> {
  const { accessToken, adId, status } = input
  const endpoint = `${DEFAULT_API_VERSION}/${adId}`

  return rescue(endpoint, async () => {
    await facebookAdsGraphClient.postJsonFields<unknown>(endpoint, {
      access_token: accessToken,
      status,
    })
  })
}

/** Meta's `id IN` filter keeps each request within its per-request limit. */
const ID_FILTER_CHUNK = 50

/**
 * Batch-reads `effective_status` for the ads list view (Meta is the source of
 * truth, never the DB's configured status).
 *
 * Meta removed the root multi-id read (`GET /?ids=a,b`, removed from v26.0), so
 * ads are read from their ad account's edge with an `id IN` filter, chunked and
 * never one call per id. A filtered read drops non-ACTIVE ads unless
 * `effective_status` widens it (without `DELETED`, which Meta refuses on a
 * filtered read: a deleted ad is not returned, see `ID_LOOKUP_EFFECTIVE_STATUSES`).
 */
export function listAdsByIds(input: {
  accessToken: string
  adAccountId: string
  adIds: string[]
  /** Also read each ad's campaign and ad set (id and name): a report that has no insights row to take them from (its numbers are stored) needs them. */
  withParents?: boolean
  /** Also read each ad's creative (`id`, `name` and `actor_id`, the Page that runs it): the reporting lookups ask for it; management and status reads keep their minimal fields. */
  withPageIdentity?: boolean
  /** Asked before every request (each chunk and page); true aborts the lookup with `GraphReadStoppedError`. */
  shouldStop?: () => Promise<boolean>
}): Promise<AdWithParents[]> {
  const { accessToken, adAccountId, adIds, shouldStop, withParents } = input
  const fields = [
    AD_FIELDS,
    ...(withParents ? [PARENT_FIELDS] : []),
    ...(input.withPageIdentity ? [CREATIVE_IDENTITY_FIELD] : []),
  ].join(",")
  if (adIds.length === 0) {
    return Promise.resolve([])
  }
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/ads`

  return rescue(endpoint, async () => {
    const ads: AdWithParents[] = []
    for (let i = 0; i < adIds.length; i += ID_FILTER_CHUNK) {
      const chunk = adIds.slice(i, i + ID_FILTER_CHUNK)
      const rows = await fetchAllPages<unknown>(
        endpoint,
        {
          fields,
          filtering: JSON.stringify([
            { field: "id", operator: "IN", value: chunk },
          ]),
          effective_status: JSON.stringify(ID_LOOKUP_EFFECTIVE_STATUSES),
          limit: String(ADS_PAGE_LIMIT),
          access_token: accessToken,
        },
        { shouldStop },
      )
      ads.push(...rows.map((row) => adWithParentsSchema.parse(row)))
    }
    return ads
  })
}

const ACCOUNT_AD_FIELDS = `id,name,status,effective_status,issues_info,ad_review_feedback,${PARENT_FIELDS},${CREATIVE_IDENTITY_FIELD}`

const accountAdSchema = adSchema.extend({
  campaign: idNameSchema.optional(),
  adset: idNameSchema.optional(),
  creative: creativeSchema.optional(),
  issues_info: issuesInfoSchema,
  ad_review_feedback: adReviewFeedbackSchema,
})
export type AccountAd = z.infer<typeof accountAdSchema>

const EXCLUDED_INVENTORY_STATUSES = ["ARCHIVED", "DELETED"]

const INVENTORY_EFFECTIVE_STATUSES = ALL_ADS_EFFECTIVE_STATUSES.filter(
  (status) => !EXCLUDED_INVENTORY_STATUSES.includes(status),
)

/** Every ad of the account except archived and deleted ones, with its configured status, issues and review feedback, in one cursor-paged read. */
export function listAccountAds({
  accessToken,
  adAccountId,
  maxRows = REPORTING_MAX_ROWS,
  shouldStop,
  attempts,
}: {
  accessToken: string
  adAccountId: string
  maxRows?: number
  shouldStop?: () => Promise<boolean>
  attempts?: GraphAttemptControl
}): Promise<BoundedPages<AccountAd>> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/ads`

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      {
        fields: ACCOUNT_AD_FIELDS,
        effective_status: JSON.stringify(INVENTORY_EFFECTIVE_STATUSES),
        limit: String(ADS_PAGE_LIMIT),
        access_token: accessToken,
      },
      { maxRows, shouldStop, ...(attempts ? { attempts } : {}) },
    )
    return { data: z.array(accountAdSchema).parse(data), truncated }
  })
}
