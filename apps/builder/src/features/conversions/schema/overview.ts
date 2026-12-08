import {
  conversionClassificationSchema,
  conversionReadSourceSchema,
  getOverviewInput,
  MAX_OVERVIEW_DESTINATIONS,
} from "@chatbotx.io/business"
import {
  conversionSources,
  conversionStatuses,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import { conversionFilterShape } from "./event"

const { destinationKey: _singleDestination, ...overviewFilterShape } =
  conversionFilterShape

export const getConversionsOverviewRequest = getOverviewInput
  .omit({ workspaceId: true, rangeDays: true })
  .extend({
    from: getOverviewInput.shape.from.describe(
      "First day, `YYYY-MM-DD` in the workspace time zone. Defaults to 29 days before `to`; at most 13 months back.",
    ),
    to: getOverviewInput.shape.to.describe(
      "Last day, `YYYY-MM-DD` in the workspace time zone. Defaults to today.",
    ),
    ...overviewFilterShape,
    destinationKeys: getOverviewInput.shape.destinationKeys.describe(
      `Only these destinations (at most ${MAX_OVERVIEW_DESTINATIONS}). Get the keys from \`conversionDestinations.list\` (\`destinationKey\`). Omit for all destinations.`,
    ),
  })

/** The Overview page's request: the public one plus a range given in days, resolved in the workspace time zone. */
export const getConversionsOverviewPageRequest =
  getConversionsOverviewRequest.extend({
    rangeDays: getOverviewInput.shape.rangeDays,
  })

const statusCountsSchema = z.record(conversionStatuses, z.number().int())

const totalsSchema = z.object({
  counts: statusCountsSchema,
  purchases: z.number().int().describe("Purchase events that were sent."),
  leads: z.number().int().describe("Lead events that were sent."),
  values: z
    .array(z.object({ currency: z.string(), value: z.string() }))
    .describe(
      "Value of the sent events per currency; currencies are never added together.",
    ),
})

/** Destinations per state, mutually exclusive. */
export const destinationStatusCountsSchema = z.record(
  conversionClassificationSchema,
  z.number().int(),
)

export const conversionsOverviewResponse = z.object({
  range: z.object({
    from: z.string(),
    to: z.string(),
    timezone: z.string(),
    previous: z
      .object({ from: z.string(), to: z.string() })
      .describe("The period of equal length before the range."),
  }),
  totals: totalsSchema.describe(
    "Summed over the parts that answered; `sources` says which did not.",
  ),
  previousTotals: totalsSchema.describe(
    "The same figures for the previous period (history and Google Ads only).",
  ),
  series: z.array(z.object({ date: z.string(), counts: statusCountsSchema })),
  byEvent: z.array(z.object({ event: z.string(), counts: statusCountsSchema })),
  bySource: z.array(
    z.object({ source: conversionSources, counts: statusCountsSchema }),
  ),
  destinationStatus: destinationStatusCountsSchema
    .nullable()
    .describe(
      "Destinations per state (each destination counted once); null when that part failed.",
    ),
  connectedDestinations: z
    .number()
    .int()
    .nullable()
    .describe(
      "Destinations that hold a connection, whatever their state (a first connect that failed is not one); null when that part failed.",
    ),
  sources: z
    .array(conversionReadSourceSchema)
    .describe(
      "Which part of the answer was read and whether it worked. A part with `status: error` is missing from the figures.",
    ),
})
