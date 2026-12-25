import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { facebookAdsGraphClient } from "../lib/http-client"
import { facebookAdsLogger } from "../logger"
import {
  MESSAGING_AD_SET_BID_STRATEGY,
  MESSAGING_AD_SET_BILLING_EVENT,
  META_STATUS,
  PARTNERSHIP_AD_FORMAT_BOTH_IDENTITIES,
  PARTNERSHIP_AD_READY,
  PARTNERSHIP_AD_SET_DESTINATION_TYPE,
  PARTNERSHIP_AD_SET_OPTIMIZATION_GOAL,
  PARTNERSHIP_CONTENT_FIELDS,
  PARTNERSHIP_PLATFORM_INSTAGRAM,
} from "../messaging-ads/constants"
import type {
  CreatePartnershipAdCreativeInput,
  CreatePartnershipAdSetInput,
  ListPartnershipContentInput,
  PartnershipContentPage,
} from "../messaging-ads/partnership-types"
import type { MetaAdCreative, MetaAdSet } from "../messaging-ads/types"

const createResponseSchema = z.object({ id: z.string().trim().min(1) })

const adAccountBusinessSchema = z.object({
  business: z.object({ id: z.string().trim().min(1) }).optional(),
})

/**
 * `GET /act_{id}?fields=business{id}`: the Business Manager that owns the ad
 * account, "if this ad account is owned by one" (ad account reference). Null
 * when it has none; the Content Discovery API needs a business id.
 */
export function getAdAccountBusinessId(
  accessToken: string,
  adAccountId: string,
): Promise<string | null> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}`
  return rescue(endpoint, async () => {
    const response = await facebookAdsGraphClient.get<unknown>(endpoint, {
      searchParams: { fields: "business{id}", access_token: accessToken },
    })
    return adAccountBusinessSchema.parse(response).business?.id ?? null
  })
}

/** An optional field of an item Meta may send in an unexpected type: it reads as absent, it never fails the page. */
const lenient = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined)

/** A Graph id sent as a string or a safe integer, kept as a string (a large id stays exact only as a string). */
const graphId = z.union([
  z.string().trim().min(1),
  z
    .number()
    .int()
    .refine(Number.isSafeInteger)
    .transform((id) => String(id)),
])

const eligibilityErrorSchema = z.object({
  code: lenient(z.string()),
  message: lenient(z.string()),
  severity: lenient(z.string()),
})

// Shape per the response field table of the Content Discovery API page: every
// field but `content_id` is opt-in and `partnership_info` is an array with one
// entry per tagged partner, each with its own eligibility. The brand's entry is
// the one whose `tagged_partner` is the brand, never simply the first; Meta's
// creator solution design says so and that the values come back lowercase
// (`ad_ready`) although the docs print them uppercase.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/partnership-ads/content-discovery-api
// https://github.com/facebookincubator/catalogue-of-api-solutions/blob/main/solutions/creators/SOLUTION-DESIGN.md
const contentSchema = z.object({
  content_id: z.string().trim().min(1),
  permalink: lenient(z.string()),
  caption: lenient(z.string()),
  media_type: lenient(z.string()),
  creation_time: lenient(z.string()),
  author: lenient(
    z.object({
      display_name: lenient(z.string()),
      ig_user_id: lenient(z.string()),
    }),
  ),
  ad_usage: lenient(z.string()),
  partnership_info: lenient(
    z.array(
      z.object({
        tagged_partner: lenient(
          z.object({
            ig_user_id: lenient(graphId),
            fb_page_id: lenient(graphId),
          }),
        ),
        ad_eligibility: lenient(z.string()),
        permission_status: lenient(z.string()),
        eligibility_errors: z.array(eligibilityErrorSchema).catch([]),
      }),
    ),
  ),
})

const contentPageSchema = z.object({
  data: z.array(z.unknown()),
  paging: lenient(
    z.object({
      cursors: lenient(z.object({ after: lenient(z.string()) })),
      next: lenient(z.string()),
    }),
  ),
})

/**
 * The "Direct lookup parameters" of the Content Discovery API: one of
 * `content_ids`, `permalinks` or `ad_codes` (max 50 each), never combined with
 * filters or paging. The encoding is the one `content_ids` already uses (a JSON
 * array); that it is accepted for the other two is UNVERIFIED until a live call.
 */
function directLookupParams(
  input: ListPartnershipContentInput,
): Record<string, string> | null {
  const lookups = {
    content_ids: input.contentIds,
    permalinks: input.permalinks,
    ad_codes: input.adCodes,
  }
  const found = Object.entries(lookups).find(([, values]) => values?.length)
  return found ? { [found[0]]: JSON.stringify(found[1]) } : null
}

/**
 * `GET /{business-id}/partnership-ads-advertisable-content` (Content Discovery
 * API): creator posts the brand's Instagram account can promote. Needs
 * `business_management`, `instagram_branded_content_ads_brand` and
 * `instagram_basic`.
 * https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/partnership-ads/content-discovery-api
 */
export function listPartnershipContent(
  input: ListPartnershipContentInput,
): Promise<PartnershipContentPage> {
  const endpoint = `${DEFAULT_API_VERSION}/${input.businessId}/partnership-ads-advertisable-content`
  const lookupParams = directLookupParams(input) ?? {
    // UNVERIFIED encoding: the docs type `platform_types` as a vector of
    // enums without a query-string example; a JSON array is Graph's usual form.
    platform_types: JSON.stringify([PARTNERSHIP_PLATFORM_INSTAGRAM]),
    limit: String(input.limit),
    ...(input.after ? { after: input.after } : {}),
  }

  return rescue(endpoint, async () => {
    const response = await facebookAdsGraphClient.get<unknown>(endpoint, {
      searchParams: {
        ig_user_id: input.igUserId,
        fb_page_id: input.pageId,
        fields: PARTNERSHIP_CONTENT_FIELDS,
        access_token: input.accessToken,
        ...lookupParams,
      },
    })
    // An answer that is not a page throws (like every other read here): reading it as empty would tell the user the post is not advertisable.
    const page = contentPageSchema.parse(response)
    const items = page.data.flatMap((raw) => {
      const item = contentSchema.safeParse(raw)
      if (!item.success) {
        facebookAdsLogger.warn(
          { endpoint },
          "Skipped a Content Discovery item without a content_id",
        )
        return []
      }
      const info = item.data.partnership_info?.find(
        (entry) =>
          (entry.tagged_partner?.ig_user_id !== undefined &&
            entry.tagged_partner.ig_user_id === input.igUserId) ||
          (entry.tagged_partner?.fb_page_id !== undefined &&
            entry.tagged_partner.fb_page_id === input.pageId),
      )
      return [
        {
          contentId: item.data.content_id,
          permalink: item.data.permalink,
          caption: item.data.caption,
          mediaType: item.data.media_type,
          createdAt: item.data.creation_time,
          author: item.data.author && {
            displayName: item.data.author.display_name,
            igUserId: item.data.author.ig_user_id,
          },
          adUsage: item.data.ad_usage,
          isAdReady:
            info?.ad_eligibility?.toUpperCase() === PARTNERSHIP_AD_READY,
          permissionStatus: info?.permission_status,
          eligibilityErrors: info?.eligibility_errors ?? [],
        },
      ]
    })
    return {
      items,
      nextCursor: page.paging?.next
        ? (page.paging.cursors?.after ?? null)
        : null,
    }
  })
}

/**
 * `POST /act_{adAccount}/adsets` for a partnership ad, always PAUSED.
 * `billing_event=IMPRESSIONS` with `optimization_goal=POST_ENGAGEMENT` is the
 * pair on Meta's billing-events page.
 * https://developers.facebook.com/documentation/ads-commerce/marketing-api/bidding/overview/billing-events
 * `destination_type=ON_POST`: see PARTNERSHIP_AD_SET_DESTINATION_TYPE. Not yet
 * checked end to end on a real account; `promoted_object` is still omitted.
 */
export function createPartnershipAdSet({
  accessToken,
  adAccountId,
  campaignId,
  name,
  dailyBudgetMinorUnits,
  targeting,
  startTime,
  endTime,
}: CreatePartnershipAdSetInput): Promise<MetaAdSet> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/adsets`
  return rescue(endpoint, async () => {
    const response = await facebookAdsGraphClient.postJsonFields<unknown>(
      endpoint,
      {
        access_token: accessToken,
        name,
        campaign_id: campaignId,
        daily_budget: dailyBudgetMinorUnits,
        billing_event: MESSAGING_AD_SET_BILLING_EVENT,
        optimization_goal: PARTNERSHIP_AD_SET_OPTIMIZATION_GOAL,
        destination_type: PARTNERSHIP_AD_SET_DESTINATION_TYPE,
        bid_strategy: MESSAGING_AD_SET_BID_STRATEGY,
        targeting,
        status: META_STATUS.paused,
        ...(startTime ? { start_time: startTime } : {}),
        ...(endTime ? { end_time: endTime } : {}),
      },
    )
    return createResponseSchema.parse(response)
  })
}

/**
 * `POST /act_{adAccount}/adcreatives` from an existing Instagram media id: the
 * documented "boost existing media" creative.
 * https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/partnership-ads/ads-creation/boost-existing-post
 */
export function createPartnershipAdCreative({
  accessToken,
  adAccountId,
  name,
  pageId,
  instagramId,
  contentId,
}: CreatePartnershipAdCreativeInput): Promise<MetaAdCreative> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/adcreatives`
  return rescue(endpoint, async () => {
    const response = await facebookAdsGraphClient.postJsonFields<unknown>(
      endpoint,
      {
        access_token: accessToken,
        name,
        object_id: pageId,
        source_instagram_media_id: contentId,
        facebook_branded_content: { sponsor_page_id: pageId },
        instagram_branded_content: { sponsor_id: instagramId },
        branded_content: { ad_format: PARTNERSHIP_AD_FORMAT_BOTH_IDENTITIES },
      },
    )
    return createResponseSchema.parse(response)
  })
}
