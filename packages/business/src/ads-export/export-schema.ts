import { contactActivityAdProviders } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  adsAttributedAdsQuerySchema,
  attributedAdsLevels,
  attributedAdsSortKeys,
  MAX_ATTRIBUTED_ADS_ROWS,
} from "../ads-attribution/attributed-ads-schema"
import { adsTimeReportQuerySchema } from "../ads-attribution/time-report-schema"
import { splitCommaList } from "../ads-conversion/channel-fields"
import { ADS_COLUMN_IDS } from "./columns"

/** The Time tab's columns, in the table's order: one conversation column per network, then "other" (clicks that did not say). */
export const TIME_EXPORT_COLUMN_IDS = [
  "adConversations",
  ...contactActivityAdProviders.options.map(
    (network) => `conversations.${network}` as const,
  ),
  "conversations.other",
  "organicConversations",
  "allConversations",
  "phones",
  "newOrders",
  "closedOrders",
  "unknownOrders",
  "closeRate",
  "revenue",
] as const
export type TimeExportColumnId = (typeof TIME_EXPORT_COLUMN_IDS)[number]

/** The largest file the export builds; a larger one is refused, never cut. */
export const MAX_ADS_EXPORT_BYTES = 8 * 1024 * 1024
const MAX_EXPORT_COLUMNS = 64

export const adsReportExportTabs = z.enum(["time", "attributed"])

const time = adsTimeReportQuerySchema.shape
const attributed = adsAttributedAdsQuerySchema.shape

/** The fields only the Ads tab (`tab: attributed`) reads. */
const ATTRIBUTED_ONLY_FIELDS = [
  "level",
  "adAccountId",
  "status",
  "campaignId",
  "adSetId",
  "creativeId",
  "search",
  "withConversationsOnly",
  "sortBy",
  "sortDirection",
  "sortCurrency",
  "page",
  "perPage",
] as const

const exportQueryObject = z.object({
  tab: adsReportExportTabs.describe(
    "Which report: `time` (the Time tab, `ads.getTimeReport`) or `attributed` (the Ads tab, `ads.getAttributedAds`, at `level`).",
  ),
  columns: z
    .preprocess(
      splitCommaList,
      z.array(z.string().trim().min(1).max(64)).min(1).max(MAX_EXPORT_COLUMNS),
    )
    .describe(
      `The columns of the file, in order (an array, or comma-separated in a query string), each once. \`tab: time\`: ${TIME_EXPORT_COLUMN_IDS.join(", ")}. \`tab: attributed\`: the Ads table's column ids, ${ADS_COLUMN_IDS.join(", ")} (\`click\`, \`ctr\` and \`cpc\` are Meta's link clicks for Meta rows, as on the page).`,
    ),
  from: time.from,
  to: time.to,
  bucket: time.bucket
    .optional()
    .describe(
      "`tab: time` only, and required there: the bucket size, as `ads.getTimeReport`.",
    ),
  network: time.network,
  channel: time.channel.describe(
    "Count only this channel. `tab: time`: the credited click's channel, else the conversation's own. `tab: attributed`: as `ads.getAttributedAds`: Messenger also lists the rows of the ads run by the Facebook Pages of all your Messenger inboxes; other channels, the rows with our numbers there.",
  ),
  inboxIds: time.inboxIds.describe(
    "Count only these inboxes, as `id` from `inboxes.list` (an array, or comma-separated in a query string), at most 50. `tab: time`: any channel, the credited click's inbox, else the conversation's own. `tab: attributed`: as `ads.getAttributedAds`: Messenger inboxes also list the rows of the ads run by their Facebook Page, other channels the rows with our numbers there; with `channel`, all must be inboxes of it. An id that is not the workspace's (or is off `channel`, `tab: attributed`) is a 400 `invalidInboxIds`.",
  ),
  phoneCountMode: time.phoneCountMode,
  level: attributedAdsLevels
    .optional()
    .describe(
      "`tab: attributed` only: `campaign`, `adSet` or `ad` (default), as `ads.getAttributedAds`.",
    ),
  adAccountId: attributed.adAccountId,
  status: attributed.status,
  campaignId: attributed.campaignId,
  adSetId: attributed.adSetId,
  creativeId: attributed.creativeId,
  search: attributed.search,
  withConversationsOnly: z
    .boolean()
    .optional()
    .describe("`tab: attributed` only: as `ads.getAttributedAds`."),
  sortBy: attributedAdsSortKeys
    .optional()
    .describe(
      "`tab: attributed` only: the row order, as `ads.getAttributedAds` (default `closedOrders`).",
    ),
  sortDirection: z
    .enum(["asc", "desc"])
    .optional()
    .describe("`tab: attributed` only: as `ads.getAttributedAds`."),
  sortCurrency: attributed.sortCurrency,
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "Accepted so a page's own input can be sent as is; ignored: the file has every matching row.",
    ),
  perPage: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "Accepted so a page's own input can be sent as is; ignored: the file has every matching row.",
    ),
})
type ExportQueryObject = z.output<typeof exportQueryObject>

/** The Time report's input of an export request. */
export const timeReportInputOf = (input: ExportQueryObject) => ({
  from: input.from,
  to: input.to,
  bucket: input.bucket,
  network: input.network,
  channel: input.channel,
  inboxIds: input.inboxIds,
  phoneCountMode: input.phoneCountMode,
})

/** The Ads report's input of an export request; paging is left to its default (the file is not paged). */
export const attributedReportInputOf = (input: ExportQueryObject) => ({
  from: input.from,
  to: input.to,
  level: input.level,
  network: input.network,
  adAccountId: input.adAccountId,
  status: input.status,
  channel: input.channel,
  inboxIds: input.inboxIds,
  phoneCountMode: input.phoneCountMode,
  campaignId: input.campaignId,
  adSetId: input.adSetId,
  creativeId: input.creativeId,
  search: input.search,
  withConversationsOnly: input.withConversationsOnly,
  sortBy: input.sortBy,
  sortDirection: input.sortDirection,
  sortCurrency: input.sortCurrency,
})

const forwardIssues = (
  result: z.ZodSafeParseResult<unknown>,
  ctx: z.RefinementCtx,
) => {
  for (const issue of result.error?.issues ?? []) {
    ctx.addIssue({
      code: "custom",
      path: issue.path,
      message: issue.message,
    })
  }
}

function checkColumns(input: ExportQueryObject, ctx: z.RefinementCtx) {
  const known = new Set<string>(
    input.tab === "time" ? TIME_EXPORT_COLUMN_IDS : ADS_COLUMN_IDS,
  )
  const seen = new Set<string>()
  input.columns.forEach((id, index) => {
    if (!known.has(id)) {
      ctx.addIssue({
        code: "custom",
        path: ["columns", index],
        message: `Unknown column "${id}" for tab ${input.tab}`,
      })
    } else if (seen.has(id)) {
      ctx.addIssue({
        code: "custom",
        path: ["columns", index],
        message: `Column "${id}" is listed twice`,
      })
    }
    seen.add(id)
  })
}

/** The request of `ads.exportReport`: the tab's own report input (same rules) and the columns to write. */
export const adsReportExportQuerySchema = exportQueryObject.superRefine(
  (input, ctx) => {
    checkColumns(input, ctx)
    if (input.tab === "attributed") {
      if (input.bucket !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["bucket"],
          message: "bucket is only for tab time",
        })
      }
      forwardIssues(
        adsAttributedAdsQuerySchema.safeParse(attributedReportInputOf(input)),
        ctx,
      )
      return
    }
    for (const field of ATTRIBUTED_ONLY_FIELDS) {
      if (input[field] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${field} is only for tab attributed`,
        })
      }
    }
    if (input.bucket === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["bucket"],
        message: "bucket is required for tab time",
      })
      return
    }
    forwardIssues(
      adsTimeReportQuerySchema.safeParse(timeReportInputOf(input)),
      ctx,
    )
  },
)
export type AdsReportExportQuery = z.output<typeof adsReportExportQuerySchema>

export const adsReportExportInputSchema = adsReportExportQuerySchema.safeExtend(
  { workspaceId: zodBigintAsString() },
)
export type AdsReportExportInput = z.input<typeof adsReportExportInputSchema>

export const adsReportExportSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    fileName: z.string().describe("A file name for the download."),
    mimeType: z.literal("text/csv;charset=utf-8"),
    csv: z
      .string()
      .describe(
        "The whole file: a UTF-8 byte-order mark, the header, one line per row, the totals, then after an empty line the report's notes (`key,value`).",
      ),
    rowCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Rows of the report in the file, without the totals."),
    dataAsOf: z.iso.datetime().describe("When the numbers were read."),
  }),
  z.object({
    state: z.literal("tooLarge"),
    reason: z
      .enum(["tooManyRows", "rangeTooLong", "fileTooLarge"])
      .describe(
        `No file is built. \`tooManyRows\`: the Ads report has more than ${MAX_ATTRIBUTED_ADS_ROWS} rows; \`rangeTooLong\`: the whole-day range is over 366 days; \`fileTooLarge\`: the file would be over ${MAX_ADS_EXPORT_BYTES / 1024 / 1024} MiB. Narrow the range, network, channel, inboxes or columns.`,
      ),
  }),
])
export type AdsReportExport = z.infer<typeof adsReportExportSchema>
