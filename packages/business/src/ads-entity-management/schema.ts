import {
  adsChangeActorKinds,
  adsChangeStateSchema,
  contactActivityAdProviders,
} from "@chatbotx.io/database/partials"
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
  confirmSpend: z
    .boolean()
    .optional()
    .describe(
      "Only for `active`: set it only after a person confirmed the spend warning. Turning on is judged by the spend guard rails (`ads.getSpendGuardRails`) on the budgets it switches on, counted with everything committed through this product in the last 24 hours: above the enforced maximum the whole call is refused with `aboveMaximum` (nobody can confirm past it); above the warning ratio of the account's usual daily spend it is refused with `confirmSpendRequired` until this is true. A campaign or ad set the inventory has not seen in the last 24 hours is refused with `inventoryUnavailable` (nothing is sent). A refusal here applies to every id of the call.",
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
  // Turning on is a spend path: the spend guard rails (see `activation.ts`).
  "confirmSpendRequired",
  "aboveMaximum",
  "maximumUnverifiable",
  // The workspace requires a second person to approve this kind of change: stage it (`ads.stageChange`) instead.
  "approvalRequired",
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

export const MAX_CHANGES_PER_PAGE = 100

/** What a history filter or a history row can name: a budget is one field here (its daily and lifetime kinds are kept apart in the stored rows). */
export const changeHistoryFields = [
  "status",
  "name",
  "budget",
  "spendCap",
  "startTime",
  "endTime",
  "bidAmount",
] as const

export const listChangesInputSchema = z.object({
  network: entityTarget.network
    .optional()
    .describe("Only changes at this ad network."),
  level: adsLevels.optional().describe("Only changes at this level."),
  objectId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "Only changes of this object (the network's own id, as `ads.updateEntityStatus` takes it).",
    ),
  adAccountId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe("Only changes in this ad account."),
  field: z
    .enum(changeHistoryFields)
    .optional()
    .describe(
      "Only changes of this field (`budget` covers daily and lifetime budgets).",
    ),
  actorKind: z
    .enum(adsChangeActorKinds)
    .optional()
    .describe(
      "Only changes made by people in the builder (`member`) or by API tokens, the CLI and MCP clients (`token`).",
    ),
  actorId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "Only changes made by this member (their user id) or this token; use with `actorKind`. Without administrator rights you may name only yourself.",
    ),
  state: adsChangeStateSchema
    .optional()
    .describe("Only changes that ended in this state."),
  from: z.iso
    .datetime()
    .optional()
    .describe("Only changes made at or after this time."),
  to: z.iso
    .datetime()
    .optional()
    .describe("Only changes made before this time."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_CHANGES_PER_PAGE)
    .default(50)
    .describe("Changes per page, at most 100."),
  cursor: z
    .string()
    .max(512)
    .optional()
    .describe("`nextCursor` of the previous page, to read the next one."),
})
export type ListChangesInput = z.infer<typeof listChangesInputSchema>

export const adsChangeSchema = z.object({
  id: z.string(),
  requestId: z
    .string()
    .describe("The call that made it; every object of one call shares it."),
  createdAt: z.iso.datetime(),
  actor: z.object({
    kind: z
      .enum(adsChangeActorKinds)
      .describe(
        "`member`: a person in the builder; `token`: an API token, the CLI or an MCP client.",
      ),
    id: z
      .string()
      .nullable()
      .describe(
        "The member's id or the token's. Null on another person's change unless you are a workspace superAdmin or use a token with the `adsAdmin` scope; your own changes always show it.",
      ),
    name: z
      .string()
      .nullable()
      .describe(
        "The member's name. Only a workspace superAdmin or a token with the `adsAdmin` scope sees it; everyone else gets null (the kind still says person or token).",
      ),
  }),
  network: z.string(),
  adAccountId: z.string().nullable(),
  currency: z
    .string()
    .nullable()
    .describe(
      "The ad account's currency, for the amounts of a budget, spend cap or bid; null when we no longer hold the account.",
    ),
  level: adsLevels,
  objectId: z.string(),
  objectName: z
    .string()
    .nullable()
    .describe(
      "The object's name in our synced copy now (it may have been renamed since); null when we do not hold it.",
    ),
  field: z
    .string()
    .describe(
      "What was changed: `status`, `name`, `dailyBudget`, `lifetimeBudget`, `spendCap`, `startTime`, `endTime` or `bidAmount`.",
    ),
  expected: z
    .string()
    .nullable()
    .describe(
      "The value read just before sending, in the network's own words; null when nothing was read.",
    ),
  target: z.string().nullable().describe("What was asked for."),
  observed: z
    .string()
    .nullable()
    .describe(
      "The value read back afterwards, in the network's own words; null when it was not read.",
    ),
  state: adsChangeStateSchema.describe(
    "`applied`: the read-back shows the target (also when it already was there); `rejected`: nothing was changed; `accepted`: the network applies it later (`effectiveAt`); `unknown`: no proof either way (a timeout, or a read that still shows the old value, which can land later): look at the object before trying again. Never retried by us.",
  ),
  code: z
    .string()
    .nullable()
    .describe(
      "Why, when it did not simply apply: the refusal code, `alreadyAtTarget`, `recovered` or `unattributed` (a later read found the target but the send's own answer was lost: we cannot say our send did it), `sendAttempted` (sent, the answer was lost and is not recovered yet) or `writeUnconfirmed` / `readBackFailed`.",
    ),
  effectiveAt: z.iso.datetime().nullable(),
  vendorTaskId: z.string().nullable(),
})
export type AdsChangeItem = z.infer<typeof adsChangeSchema>

export const listChangesOutputSchema = z.object({
  changes: z.array(adsChangeSchema),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass it as `cursor` for the next page; null on the last page."),
})
export type ListChangesOutput = z.infer<typeof listChangesOutputSchema>
