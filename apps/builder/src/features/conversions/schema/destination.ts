import {
  CONVERSION_DESTINATIONS_DEFAULT_PAGE,
  conversionDestinationItemSchema,
  destinationKeySchema,
  listDestinationsInput,
} from "@chatbotx.io/business"
import { CONVERSION_DESTINATIONS_MAX_PAGE } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  BULK_CONNECT_MAX_INTEGRATIONS,
  CAPI_OAUTH_CHANNELS,
} from "@/features/meta-conversions/lib/capi-connect-result"

const filters = listDestinationsInput.shape

export const listConversionDestinationsRequest = listDestinationsInput
  .omit({ workspaceId: true })
  .extend({
    classification: filters.classification.describe(
      "Only destinations in this state, for example `needsAttention`, `notConnected` or `reporting`.",
    ),
    platform: filters.platform.describe(
      "Only this platform: `meta` or `google`.",
    ),
    channel: filters.channel.describe(
      "Only Meta destinations of this channel type.",
    ),
    hasAdCustomers: filters.hasAdCustomers.describe(
      "True keeps destinations that had customers from ads in the last 30 days.",
    ),
    search: filters.search.describe("Part of the destination name."),
    sort: filters.sort.describe(
      "`operational` lists what needs attention first; `adCustomers` lists the destinations with the most ad customers first.",
    ),
    limit: filters.limit.describe(
      `Destinations per page, up to ${CONVERSION_DESTINATIONS_MAX_PAGE}. Defaults to ${CONVERSION_DESTINATIONS_DEFAULT_PAGE}.`,
    ),
    cursor: filters.cursor.describe(
      "`nextCursor` of the previous page, with the same filters and sort. Omit for the first page.",
    ),
  })

export const conversionDestinationKeyParams = z.object({
  destinationKey: destinationKeySchema.describe(
    "Destination key. Get it from `conversionDestinations.list` (`destinationKey`).",
  ),
})

export const listConversionDestinationsResponse = z.object({
  data: z
    .array(conversionDestinationItemSchema)
    .describe("Destinations on this page."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass as `cursor` for the next page; null on the last page."),
})

/** The filters of the destinations list, as the client passes them (the workspace comes from the route). */
export type ListConversionDestinationsInput = Omit<
  z.input<typeof listConversionDestinationsRequest>,
  "cursor"
>

/**
 * The browser step of a bulk connect (not a public operation: its OAuth redirect
 * is exempt). Each selection names its channel so the server refuses a mixed batch
 * itself; WhatsApp is not a channel here because its signup connects one number.
 */
export const bulkCapiConnectRequest = z.object({
  selections: z
    .array(
      z.object({
        channel: z.enum(CAPI_OAUTH_CHANNELS),
        integrationId: zodBigintAsString(),
      }),
    )
    .min(1)
    .max(BULK_CONNECT_MAX_INTEGRATIONS),
})
