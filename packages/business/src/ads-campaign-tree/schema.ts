import {
  advertisingAccountLifecycles,
  advertisingEntityStatuses,
  advertisingNetworks,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const campaignTreeLevels = z.enum(["campaign", "adSet", "ad"])
export type CampaignTreeLevel = z.infer<typeof campaignTreeLevels>

export const campaignTreeStatusFilters = z.enum([
  "any",
  ...advertisingEntityStatuses.options,
])

export const campaignTreePresenceFilters = z.enum([
  "notDeleted",
  "listed",
  "unlisted",
  "deleted",
  "all",
])

export const campaignTreeSortKeys = z.enum([
  "name",
  "status",
  "lastSyncedAt",
  "startAt",
  "endAt",
  "dailyBudget",
])

/**
 * The status choices of the Campaigns tab (and of a saved view): the default,
 * none chosen, is "all but deleted". `unlisted` and `deleted` are presence,
 * not a network-neutral status, so they are choices here and not in
 * `campaignTreeStatusFilters`.
 */
export const campaignTreeStatusChoices = z.enum([
  "active",
  "paused",
  "inReview",
  "rejected",
  "withIssues",
  "archived",
  "unlisted",
  "deleted",
])

/**
 * What a status choice asks `listCampaignTree` for: "no longer listed" and
 * "deleted" are presence, not a status, and `deleted` answers whatever the
 * presence says. No choice: every status but deleted.
 */
export const statusFilterOfChoice = (
  choice: z.infer<typeof campaignTreeStatusChoices> | undefined,
): {
  status: z.infer<typeof campaignTreeStatusFilters>
  presence: z.infer<typeof campaignTreePresenceFilters>
} => {
  switch (choice) {
    case undefined:
      return { status: "any", presence: "notDeleted" }
    case "unlisted":
      return { status: "any", presence: "unlisted" }
    case "deleted":
      return { status: "deleted", presence: "all" }
    default:
      return { status: choice, presence: "notDeleted" }
  }
}

/** The columns the Campaigns tab can hide; the name column is always shown. */
export const campaignTreeColumns = z.enum([
  "status",
  "budget",
  "spendCap",
  "schedule",
  "bid",
  "review",
  "lastSynced",
])
export type CampaignTreeColumn = z.infer<typeof campaignTreeColumns>

export const DEFAULT_CAMPAIGN_TREE_PER_PAGE = 25
export const MAX_CAMPAIGN_TREE_PER_PAGE = 100
/** The longest search text; a longer one is cut, never refused. */
export const MAX_CAMPAIGN_TREE_SEARCH_LENGTH = 100

export const listCampaignTreeInputSchema = z.object({
  level: campaignTreeLevels
    .default("campaign")
    .describe(
      "Which objects to list: `campaign`, `adSet` (a Google ad group) or `ad`. The levels are flat lists; open a campaign's ad sets with `parentId`.",
    ),
  parentId: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .describe(
      "Our `id` of a campaign (with `level: adSet`) or of an ad set (with `level: ad`): lists only its children. Without it the whole level is listed. An id of another workspace lists nothing.",
    ),
  q: z
    .string()
    .trim()
    .max(MAX_CAMPAIGN_TREE_SEARCH_LENGTH)
    .optional()
    .describe(
      "Searches the names of the objects of `level` (part of a name, any case) and their exact network id (`key`). It does not look into other levels.",
    ),
  network: advertisingNetworks
    .optional()
    .describe("Only this network: `meta`, `google` or `tiktok`."),
  adAccountId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Only this ad account, by the network's own id as `ads.getSyncHealth` lists it (Meta `act_...`, the Google customer id, the TikTok advertiser id).",
    ),
  status: campaignTreeStatusFilters
    .default("any")
    .describe(
      "The network-neutral status. `any` keeps every status. `deleted` lists what the network reported deleted or removed and answers whatever `presence` says; `unlisted` is what we stopped finding in the account.",
    ),
  presence: campaignTreePresenceFilters
    .default("notDeleted")
    .describe(
      "`notDeleted` (default): everything the network has not reported deleted, including objects it no longer lists. `listed`: only objects the last complete reads still found. `unlisted`: only objects we no longer find (they may be archived or deleted at the network: absence alone does not say which). `deleted`: only what the network itself reported deleted or removed. `all`: everything.",
    ),
  sort: campaignTreeSortKeys
    .default("name")
    .describe(
      "The sort key. An ad has no budget or schedule: `startAt`, `endAt` and `dailyBudget` sort ads by name. Empty values come last. Ties are broken by our id, so a page never repeats a row of the previous one while the copy does not change.",
    ),
  direction: z
    .enum(["asc", "desc"])
    .default("asc")
    .describe("Ascending or descending."),
  page: z.coerce
    .number()
    .int()
    .min(1)
    .default(1)
    .describe("The page, from 1. `total` says how many rows there are in all."),
  perPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_CAMPAIGN_TREE_PER_PAGE)
    .default(DEFAULT_CAMPAIGN_TREE_PER_PAGE)
    .describe(
      `Rows per page, 1 to ${MAX_CAMPAIGN_TREE_PER_PAGE} (default ${DEFAULT_CAMPAIGN_TREE_PER_PAGE}).`,
    ),
})
export type ListCampaignTreeInput = z.infer<typeof listCampaignTreeInputSchema>

const dateOrNull = z.string().nullable()

const treeAccountSchema = z.object({
  id: z.string().describe("Our id of the ad account."),
  network: advertisingNetworks,
  adAccountId: z.string().describe("The network's own account id."),
  name: z.string().nullable(),
  currency: z.string().nullable(),
  timezone: z
    .string()
    .nullable()
    .describe("The account's IANA time zone: its dates are days of this zone."),
  lifecycle: z
    .enum(advertisingAccountLifecycles.options)
    .describe(
      "`accessLost`: we cannot read the account now; what is shown is the last copy.",
    ),
  status: z
    .enum(advertisingEntityStatuses.options)
    .describe(
      "The state of the ad account itself (`disabled`, `closed`, `withIssues`, `inReview`, `rejected`, `active`, `other` when the network word is not one we read); a campaign of an account that cannot deliver is not running whatever its own status says.",
    ),
})

const budgetKinds = z.enum(["daily", "lifetime", "shared", "none"])

const settingsSchema = z.object({
  dailyBudget: z
    .string()
    .nullable()
    .describe("Decimal string in major units of `budgetCurrency`."),
  lifetimeBudget: z.string().nullable(),
  spendCap: z.string().nullable(),
  budgetCurrency: z.string().nullable(),
  budgetKind: budgetKinds.describe(
    "`shared`: a Google budget shared by several campaigns (`sharedByCount`); `none`: no budget on this object (it is set above or below it, or not reported).",
  ),
  budgetKey: z.string().nullable(),
  sharedByCount: z.number().int().nullable(),
  startAt: dateOrNull,
  endAt: dateOrNull,
  bidStrategy: z.string().nullable(),
  bidAmount: z.string().nullable(),
})

export const campaignTreeRowSchema = z.object({
  id: z
    .string()
    .describe("Our id: pass it as `parentId` to open the children."),
  level: campaignTreeLevels,
  network: advertisingNetworks,
  key: z
    .string()
    .describe(
      "The network's own id (Google ad: `adGroupId~adId`), as the reports and `ads.updateEntityStatus` use it.",
    ),
  name: z.string().nullable(),
  status: z.enum(advertisingEntityStatuses.options),
  configuredStatus: z.string().nullable(),
  effectiveStatus: z.string().nullable(),
  providerStatus: z.string().nullable(),
  statusReasons: z.array(z.string()),
  reviewStatus: z.string().nullable(),
  presence: z
    .enum(["listed", "unlisted", "deleted"])
    .describe(
      '`unlisted`: the network no longer lists it (shown as "no longer listed"; it may be archived or deleted there). `deleted`: the network itself reported it deleted or removed.',
    ),
  lastSyncedAt: dateOrNull.describe(
    "When a sync last saw the object; for an unlisted one, the last time it was seen.",
  ),
  providerCreatedAt: dateOrNull,
  providerUpdatedAt: dateOrNull,
  account: treeAccountSchema,
  campaignKey: z.string().nullable(),
  adSetKey: z.string().nullable(),
  settings: settingsSchema
    .nullable()
    .describe("Null for an ad: it has no budget, schedule or bid of its own."),
  childCounts: z
    .object({ adSets: z.number().int(), ads: z.number().int() })
    .nullable()
    .describe(
      "Null for an ad. The children `parentId` would list by default (not deleted, unlisted ones included); an ad set has no `adSets`.",
    ),
})
export type CampaignTreeRow = z.infer<typeof campaignTreeRowSchema>

export const listCampaignTreeOutputSchema = z.object({
  rows: z.array(campaignTreeRowSchema),
  total: z
    .number()
    .int()
    .describe("Rows matching all filters, over every page."),
  page: z.number().int(),
  perPage: z.number().int(),
  accounts: z
    .array(treeAccountSchema)
    .nullable()
    .describe(
      "Every ad account the list can show, with the same rules as the rows: returned by a read without `parentId` (any page), null when `parentId` is set.",
    ),
})
export type ListCampaignTreeOutput = z.infer<
  typeof listCampaignTreeOutputSchema
>
