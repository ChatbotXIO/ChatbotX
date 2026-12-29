import {
  ADS_SAVED_VIEW_NAME_MAX_LENGTH,
  advertisingNetworks,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import {
  campaignTreeColumns,
  campaignTreeLevels,
  campaignTreeSortKeys,
  campaignTreeStatusChoices,
  MAX_CAMPAIGN_TREE_PER_PAGE,
  MAX_CAMPAIGN_TREE_SEARCH_LENGTH,
} from "../ads-campaign-tree/schema"

export const DEFAULT_SAVED_VIEWS_PER_PAGE = 50

export const savedViewVisibilities = z.enum(["personal", "shared"])

/**
 * What a view restores on the Campaigns tab. It is the tab's own state, so its
 * parts mean what the same names mean in `ads.listCampaignTree`; paging and
 * the open rows are not part of a view.
 */
export const savedViewConfigSchema = z.object({
  level: campaignTreeLevels
    .default("campaign")
    .describe("`campaign`, `adSet` (a Google ad group) or `ad`."),
  network: advertisingNetworks.optional().describe("Only this network."),
  adAccountId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Only this ad account, by the network's own id."),
  status: campaignTreeStatusChoices
    .optional()
    .describe(
      "The status choice of the tab; left out: every status but deleted. `unlisted` and `deleted` are what the tab's status filter offers beside the neutral statuses.",
    ),
  q: z
    .string()
    .trim()
    .max(MAX_CAMPAIGN_TREE_SEARCH_LENGTH)
    .optional()
    .describe("The search text."),
  sort: campaignTreeSortKeys.default("name"),
  direction: z.enum(["asc", "desc"]).default("asc"),
  columns: z
    .array(campaignTreeColumns)
    .min(1)
    .max(campaignTreeColumns.options.length)
    .optional()
    .describe(
      "The columns shown besides the name, which is always shown; left out: every column.",
    ),
})
export type SavedViewConfig = z.infer<typeof savedViewConfigSchema>
export type SavedViewConfigPart = keyof SavedViewConfig

const savedViewNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(ADS_SAVED_VIEW_NAME_MAX_LENGTH)
  .describe(
    "The view's name, 1 to 80 characters. Unique, whatever the case, among the shared views, and among your own personal ones.",
  )

export const savedViewIdInputSchema = z.object({
  id: z.string().regex(/^\d+$/).describe("Our id of the saved view."),
})

export const listSavedViewsInputSchema = z.object({
  page: z.coerce
    .number()
    .int()
    .min(1)
    .default(1)
    .describe("The page, from 1. `total` says how many views there are."),
  perPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_CAMPAIGN_TREE_PER_PAGE)
    .default(DEFAULT_SAVED_VIEWS_PER_PAGE)
    .describe(
      `Views per page, 1 to ${MAX_CAMPAIGN_TREE_PER_PAGE} (default ${DEFAULT_SAVED_VIEWS_PER_PAGE}).`,
    ),
})
export type ListSavedViewsInput = z.infer<typeof listSavedViewsInputSchema>

export const saveViewInputSchema = z.object({
  id: savedViewIdInputSchema.shape.id
    .optional()
    .describe(
      "Given: changes that view, and only what you also give (so a rename never touches its config). Left out: creates a view, which needs `name`, `visibility` and `config`.",
    ),
  name: savedViewNameSchema.optional(),
  visibility: savedViewVisibilities
    .optional()
    .describe(
      "`shared`: every member who reads Ads sees it; only members who manage ads (and a full API token) can create, change or delete one. `personal`: only you see it (a signed-in member; not an API token). Giving the other one moves the view.",
    ),
  config: savedViewConfigSchema
    .optional()
    .describe(
      "What the view restores; replaces the stored config as a whole when given.",
    ),
  expectedUpdatedAt: z
    .string()
    .datetime()
    .optional()
    .describe(
      "With `id`: the `updatedAt` you read. The change is refused (409 `savedViewChanged`) when the view changed since, so a stale copy never overwrites a newer one.",
    ),
})
export type SaveViewInput = z.infer<typeof saveViewInputSchema>

export const savedViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  visibility: savedViewVisibilities,
  config: savedViewConfigSchema.describe(
    "What the view restores. A part stored by an older version that no longer applies is replaced by its default and named in `ignored`.",
  ),
  ignored: z
    .array(savedViewConfigSchema.keyof())
    .describe(
      "The parts of `config` that could not be read as stored (a value we no longer know) and were reset to their default: show them to the user.",
    ),
  canEdit: z
    .boolean()
    .describe(
      "Whether the caller may change or delete it: its owner for a personal view, a member who manages ads for a shared one.",
    ),
  updatedAt: z.string().describe("ISO time of the last change."),
})
export type SavedView = z.infer<typeof savedViewSchema>

export const listSavedViewsOutputSchema = z.object({
  data: z.array(savedViewSchema),
  total: z.number().int(),
  page: z.number().int(),
  perPage: z.number().int(),
})
