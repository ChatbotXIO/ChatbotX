import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  MAX_PER_PAGE,
  MAX_SEARCH_LENGTH,
  reportFailureSchemas,
  reportWarningSchema,
} from "./ad-performance-report-schema"
import { isValidDateKey } from "./date-range"

const DEFAULT_PER_PAGE = 25
const SNAPSHOT_ID_MAX_LENGTH = 64

/** The networks whose campaigns this report reads. Meta and TikTok join through the same procedure. */
export const campaignReportNetworkSchema = z.enum(["google"])
export type CampaignReportNetwork = z.infer<typeof campaignReportNetworkSchema>

export const campaignSortKeySchema = z.enum([
  "spend",
  "impressions",
  "clicks",
  "ctr",
  "cpc",
  "cpm",
  "name",
  "status",
])
export type CampaignSortKey = z.infer<typeof campaignSortKeySchema>

const dateKeySchema = z.string().refine(isValidDateKey, {
  message: "Not a calendar day",
})

export const campaignPerformanceReportQuerySchema = z
  .object({
    network: campaignReportNetworkSchema
      .default("google")
      .describe(
        "The ad network. Only `google` is supported today, and it is the default. The report is of the workspace's one connected account, returned as `adAccount.id`.",
      ),
    from: dateKeySchema.describe(
      "First day of the range (YYYY-MM-DD) in the ad account's timezone.",
    ),
    to: dateKeySchema.describe(
      "Last day of the range (YYYY-MM-DD, inclusive). At most 366 days from `from`.",
    ),
    search: z
      .string()
      .trim()
      .max(MAX_SEARCH_LENGTH)
      .optional()
      .describe("Match campaign names or ids."),
    sortBy: campaignSortKeySchema
      .default("spend")
      .describe("The column to sort by. Rows without a value come last."),
    sortDirection: z
      .enum(["asc", "desc"])
      .default("desc")
      .describe("`desc` puts the largest first."),
    page: z.number().int().min(1).default(1).describe("Page number, from 1."),
    perPage: z
      .number()
      .int()
      .min(1)
      .max(MAX_PER_PAGE)
      .default(DEFAULT_PER_PAGE)
      .describe(`Rows per page, up to ${MAX_PER_PAGE}.`),
    snapshotId: z
      .string()
      .min(1)
      .max(SNAPSHOT_ID_MAX_LENGTH)
      .optional()
      .describe(
        "The `snapshotId` of the previous page: reuses the same data so paging, sorting and searching cost no ad network call.",
      ),
  })
  .refine((input) => input.from <= input.to, {
    message: "from must be on or before to",
    path: ["to"],
  })

export const campaignPerformanceReportInputSchema =
  campaignPerformanceReportQuerySchema.safeExtend({
    workspaceId: zodBigintAsString(),
  })
export type CampaignPerformanceReportInput = z.input<
  typeof campaignPerformanceReportInputSchema
>
export type ParsedCampaignPerformanceReportInput = z.output<
  typeof campaignPerformanceReportInputSchema
>

const campaignStatusSchema = z.enum(["active", "paused", "deleted", "unknown"])
export type CampaignStatus = z.infer<typeof campaignStatusSchema>

/** Delivery of one campaign; a ratio is null when its denominator is 0. */
const deliveryShape = {
  spend: z.number().describe("Cost in `currency`."),
  impressions: z.number(),
  clicks: z.number(),
  ctr: z.number().nullable().describe("Clicks per 100 impressions."),
  cpc: z.number().nullable().describe("Cost per click, in `currency`."),
  cpm: z
    .number()
    .nullable()
    .describe("Cost per 1,000 impressions, in `currency`."),
}

const campaignRowSchema = z.object({
  campaignId: z.string(),
  campaignName: z.string(),
  network: campaignReportNetworkSchema,
  status: campaignStatusSchema,
  providerStatus: z
    .string()
    .describe("The network's own status (Google: ENABLED, PAUSED, REMOVED)."),
  currency: z.string(),
  ...deliveryShape,
})
export type CampaignRow = z.infer<typeof campaignRowSchema>

const readyCampaignReportSchema = z.object({
  state: z.literal("ready"),
  snapshotId: z.string(),
  network: campaignReportNetworkSchema,
  adAccount: z.object({
    id: z.string(),
    name: z.string().nullable(),
    currency: z.string(),
    timezone: z.string(),
  }),
  totals: z.object(deliveryShape),
  rows: z.array(campaignRowSchema),
  page: z.number(),
  perPage: z.number(),
  totalCount: z.number(),
  pageCount: z.number(),
  dataAsOf: z.number(),
  isStale: z
    .boolean()
    .describe(
      "True when the daily read budget of the ad network project is used up or the network failed: the rows are the last ones read, at `dataAsOf`.",
    ),
  warnings: z.array(reportWarningSchema),
})

export const campaignPerformanceReportSchema = z.discriminatedUnion("state", [
  readyCampaignReportSchema,
  ...reportFailureSchemas,
])
export type CampaignPerformanceReport = z.infer<
  typeof campaignPerformanceReportSchema
>
export type ReadyCampaignPerformanceReport = Extract<
  CampaignPerformanceReport,
  { state: "ready" }
>
