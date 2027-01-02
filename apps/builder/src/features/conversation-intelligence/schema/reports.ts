import {
  channelTypes,
  intelligenceReportIds,
  reportLayoutColors,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

const reportFilters = z.object({
  from: z.coerce
    .date()
    .describe("Inclusive start instant, aligned to the workspace timezone"),
  to: z.coerce
    .date()
    .describe(
      "Exclusive end instant; at most 90 days after from, and from at most two years before today in the workspace timezone",
    ),
  inboxIds: z
    .array(zodBigintAsString())
    .max(100)
    .optional()
    .describe(
      "Inbox ids from inboxes.list; omitted selects all readable Inboxes",
    ),
  channels: z
    .array(channelTypes)
    .max(50)
    .optional()
    .describe("Channel types to include; omitted selects all channels"),
})
const reportRow = z.object({
  label: z.string(),
  value: z.number().nullable(),
  series: z.string().nullable(),
  contactId: zodBigintAsString().optional(),
  contactName: z.string().optional(),
  conversationId: zodBigintAsString().optional(),
  findingCode: z.string().optional(),
  findingTitle: z.string().optional(),
})
export const reportRequest = reportFilters.extend({
  summaryOnly: z
    .boolean()
    .optional()
    .describe(
      "Set true to omit B4 rows and read them through listFindings. Defaults to the complete report.",
    ),
})
export const findingsRequest = reportFilters.extend({
  cursor: z
    .string()
    .regex(/^\d{1,16}:\d{1,19}:\d{1,2}$/)
    .optional()
    .describe("nextCursor from listFindings with the same filters and order"),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Findings per page (1–50, default 50)"),
  sort: z
    .enum(["latest", "contactId", "findingTitle", "label", "series"])
    .optional()
    .describe(
      "Order by analysis ID (default), customer, title, reason or suggested action",
    ),
  ascending: z
    .boolean()
    .optional()
    .describe("Order ascending instead of descending"),
})
export const findingsResource = z.object({
  rows: z.array(reportRow.extend({ rowId: z.string() })),
  nextCursor: z
    .string()
    .nullable()
    .describe(
      "Continue until null, including after an empty page with unavailable sources",
    ),
})
export const reportResource = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
  previousFrom: z.coerce.date(),
  timezone: z.string(),
  updatedAt: z.coerce.date(),
  cards: z.array(
    z.object({
      id: z.string(),
      tab: z.enum(["outcomes", "issues", "commitments", "business"]),
      unit: z.enum(["count", "percent", "hours"]),
      basis: z.enum(["period", "current", "series", "breakdown"]),
      value: z.number().nullable(),
      previous: z.number().nullable(),
      change: z
        .object({
          kind: z
            .enum(["percent", "points", "new", "unavailable"])
            .describe(
              "percent: relative change in %; points: difference of a rate card in percentage points (75% to 80% is +5); new: up from zero; unavailable: no usable previous value (current-state cards, or no eligible measurement)",
            ),
          value: z
            .number()
            .nullable()
            .describe("The change for percent and points; null otherwise"),
        })
        .describe("Change versus the previous equal-length period"),
      rows: z.array(reportRow),
    }),
  ),
})
export const reportExportResource = z.object({
  filename: z.string(),
  contentType: z.string(),
  content: z.string(),
})

const reportId = z.enum(intelligenceReportIds)
export const reportExportRequest = reportFilters.extend({
  cardIds: z
    .array(reportId)
    .min(1)
    .max(32)
    .optional()
    .describe(
      "Card ids (O1-O7, I1-I9, C1-C8, B1-B4) to export; omitted exports every card",
    ),
})
export const reportLayoutResource = z.object({
  order: z
    .array(reportId)
    .describe("Every card id in display order; each tab shows its own cards"),
  hidden: z.array(reportId).describe("Card ids hidden for everyone"),
  colors: reportLayoutColors,
  version: z
    .number()
    .int()
    .nonnegative()
    .describe("Pass as expectedVersion when saving; 0 before the first save"),
  updatedById: zodBigintAsString().nullable(),
  updatedAt: z.coerce.date().nullable(),
})
const expectedVersion = z
  .number()
  .int()
  .nonnegative()
  .describe("version from getReportLayout; a newer saved layout conflicts")
export const reportLayoutUpdateRequest = z.strictObject({
  expectedVersion,
  order: z
    .array(reportId)
    .max(32)
    .describe("Card ids in display order; missing cards keep catalog order"),
  hidden: z.array(reportId).max(32).describe("Card ids to hide for everyone"),
  colors: reportLayoutColors.describe(
    "Chart colour overrides as hex values; an empty map keeps the default colours",
  ),
})
export const reportLayoutResetRequest = z.strictObject({
  expectedVersion,
  scope: z
    .enum(["layout", "colors"])
    .describe(
      "layout restores the default card order and hidden cards; colors restores the default chart colours",
    ),
})
