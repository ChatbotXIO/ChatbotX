import { contactActivityAdProviders } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"

/** One call changes or reads at most this many objects (Zernio's bulk bar; Meta 100 changes a second). */
export const MAX_ENTITY_IDS = 50

const entityIds = z
  .array(z.string().trim().min(1).max(64))
  .min(1)
  .max(MAX_ENTITY_IDS)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "Each id may appear once",
  })
  .describe(
    "Up to 50 different ids of the network's objects at `level`, as `ads.getAttributedAds` returns them (`campaignId`, `adSetId`, `adKey`). Each must belong to an ad account the workspace's own connections reach; any other id is refused without calling the network.",
  )

const entityTarget = {
  network: contactActivityAdProviders.describe(
    "The ad network. `meta`, `google` and `tiktok` do this today; any other network refuses every id with `notSupported`. Google: ad set = ad group, an ad id is `adGroupId~adId`; advice exists for campaigns and ad groups only (an ad is `notSupported`). TikTok: ad set = ad group, ids are TikTok's decimal ids (an ad is `ad_id_v2`, an Upgraded Smart+ ad its `smart_plus_ad_id`); advice exists for ad groups only.",
  ),
  level: adsLevels.describe("The level of every id: campaign, ad set or ad."),
  ids: entityIds,
}

export const updateEntityStatusInputSchema = z.object({
  ...entityTarget,
  status: z
    .enum(["active", "paused"])
    .describe(
      "The objects' own switch: `active` turns them on (they may start spending), `paused` turns them off. Turning a campaign off does not change the switches of its ad sets and ads.",
    ),
})
export type UpdateEntityStatusInput = z.infer<
  typeof updateEntityStatusInputSchema
>

/** Why a row was refused or could not be confirmed. */
export const entityStatusCodes = z.enum([
  "invalidId",
  "notFound",
  "notConnected",
  "notSupported",
  "inventoryUnavailable",
  "tooSoon",
  "throttled",
  "permissionMissing",
  "reconnectRequired",
  "providerRejected",
  "providerUnavailable",
  "writeUnconfirmed",
  "readBackFailed",
])
export type EntityStatusCode = z.infer<typeof entityStatusCodes>

export const entityStatusResultSchema = z.object({
  id: z.string(),
  outcome: z
    .enum(["updated", "unchanged", "rejected", "unverified"])
    .describe(
      "`updated`: the switch was changed and the network's read-back shows it; `unchanged`: it already was; `rejected`: nothing was sent for it or the network refused it (`code`); `unverified`: the change may or may not have been made (the send or its read-back failed): look again before retrying.",
    ),
  adAccountId: z
    .string()
    .nullable()
    .describe("The ad account the id belongs to; null when it is not ours."),
  configuredStatus: z
    .string()
    .nullable()
    .describe(
      "The object's own switch as the network's read-back shows it (Meta `status`: `ACTIVE`, `PAUSED`; Google `status`: `ENABLED`, `PAUSED`; TikTok `operation_status`: `ENABLE`, `DISABLE`); null when not read back. Never a guess.",
    ),
  effectiveStatus: z
    .string()
    .nullable()
    .describe(
      "Its delivery as read back (Meta `effective_status`, e.g. `CAMPAIGN_PAUSED` for an ad whose campaign is off); null when not read back, and always null for Google and TikTok (their delivery status is not read).",
    ),
  code: entityStatusCodes.optional(),
  retryAfterSeconds: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Wait this long before changing it again (Meta allows one change per object every 30 seconds; for Google, the time left of another change in flight, or of the used-up daily budget).",
    ),
})
export type EntityStatusResult = z.infer<typeof entityStatusResultSchema>

export const updateEntityStatusOutputSchema = z.object({
  results: z
    .array(entityStatusResultSchema)
    .max(MAX_ENTITY_IDS)
    .describe("One result per requested id, in the request's order."),
})
export type UpdateEntityStatusOutput = z.infer<
  typeof updateEntityStatusOutputSchema
>

export const getEntityRecommendationsInputSchema = z.object(entityTarget)
export type GetEntityRecommendationsInput = z.infer<
  typeof getEntityRecommendationsInputSchema
>

export const entityRecommendationSchema = z.object({
  type: z
    .string()
    .nullable()
    .describe(
      "The network's name for the advice (Google: its `RecommendationType`, e.g. `CAMPAIGN_BUDGET`; TikTok: the diagnosis category and issue, e.g. `bid_and_budget:SUGGEST_BUDGET`).",
    ),
  body: z
    .string()
    .nullable()
    .describe(
      "The network's text; null when it sent none (Google and TikTok never do).",
    ),
  liftEstimate: z
    .string()
    .nullable()
    .describe(
      "The network's own sentence about the expected gain (Meta `lift_estimate`, e.g. `Up to 3% more Traffic`); null for Google and TikTok.",
    ),
  url: z
    .string()
    .nullable()
    .describe(
      "Where to act on it in the network's own tool (an https Facebook address; Google: its `metrics.optimization_score_url` on ads.google.com for the campaign and advice type); null when the network sent none or another address (TikTok: always null, its docs name no Ads Manager address).",
    ),
  objectIds: z
    .array(z.string())
    .describe("Every object the advice is about, as the network names them."),
})
export type EntityRecommendation = z.infer<typeof entityRecommendationSchema>

export const entityRecommendationsResultSchema = z.object({
  id: z.string(),
  adAccountId: z.string().nullable(),
  state: z
    .enum(["ready", "rejected", "unavailable"])
    .describe(
      "`ready`: `recommendations` is the network's advice naming this object (empty when it sent none); `rejected`: the id is not ours (`code`); `unavailable`: the advice could not be read now.",
    ),
  code: entityStatusCodes.optional(),
  recommendations: z.array(entityRecommendationSchema),
})
export type EntityRecommendationsResult = z.infer<
  typeof entityRecommendationsResultSchema
>

export const getEntityRecommendationsOutputSchema = z.object({
  results: z.array(entityRecommendationsResultSchema).max(MAX_ENTITY_IDS),
})
export type GetEntityRecommendationsOutput = z.infer<
  typeof getEntityRecommendationsOutputSchema
>
