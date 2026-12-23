import {
  adsPhoneCountModes,
  contactActivityAdProviders,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString, zodBigintIdAsString } from "@chatbotx.io/utils"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { z } from "zod"
import { splitCommaList } from "../ads-conversion/channel-fields"
import { timeBucketUnits } from "./time-buckets"

export const MAX_TIME_REPORT_DAYS = 366
export const MAX_HOURLY_TIME_REPORT_DAYS = 31
export const MAX_TIME_REPORT_INBOXES = 50
/** Reports start no earlier than this and end at most `MAX_TIME_REPORT_DAYS` after now. */
export const EARLIEST_TIME_REPORT_INSTANT = new Date("2000-01-01T00:00:00Z")

const DAY_MS = 24 * 60 * 60 * 1000

const instantSchema = z.iso.datetime({ offset: true })

const instantOf = (value: string): Date => new Date(value)

export const adsTimeReportQuerySchema = z
  .object({
    from: instantSchema.describe(
      "Start of the range, an ISO 8601 instant with an offset (inclusive).",
    ),
    to: instantSchema.describe(
      "End of the range, an ISO 8601 instant with an offset (exclusive). After `from`, at most 366 days later.",
    ),
    bucket: timeBucketUnits.describe(
      "The size of each bucket, cut in the workspace's timezone: `hour` (a range of at most 31 days), `day`, `week` (Monday to Sunday), `month` or `year`. The first and last bucket are cut to the range.",
    ),
    network: contactActivityAdProviders
      .optional()
      .describe(
        "Count only conversations and phones from this ad network. Organic and total conversations have no network, so they are null.",
      ),
    channel: channelTypes
      .optional()
      .describe(
        "Count only this channel: the credited click's channel, else the conversation's own.",
      ),
    inboxIds: z
      .preprocess(
        splitCommaList,
        z
          .array(zodBigintIdAsString())
          .min(1)
          .max(MAX_TIME_REPORT_INBOXES)
          .optional(),
      )
      .transform((ids) => (ids ? [...new Set(ids)] : undefined))
      .describe(
        "Count only these inboxes, as `id` from `inboxes.list` (an array, or comma-separated in a query string), any channel: the credited click's inbox, else the conversation's own. At most 50. An id that is not the workspace's is a 400 `invalidInboxIds`.",
      ),
    phoneCountMode: adsPhoneCountModes
      .optional()
      .describe(
        "How phones are counted for this report only: `perAdClick` (one per contact and ad click), `perContact` or `perMessage`. Omit for the workspace setting (`ads.getSettings`).",
      ),
  })
  .superRefine((input, ctx) => {
    const span = instantOf(input.to).getTime() - instantOf(input.from).getTime()
    if (span <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: "to must be after from",
      })
      return
    }
    if (
      instantOf(input.from) < EARLIEST_TIME_REPORT_INSTANT ||
      instantOf(input.to).getTime() > Date.now() + MAX_TIME_REPORT_DAYS * DAY_MS
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["from"],
        message: `The range must start in ${EARLIEST_TIME_REPORT_INSTANT.getUTCFullYear()} or later and end at most ${MAX_TIME_REPORT_DAYS} days from now`,
      })
      return
    }
    if (span > MAX_TIME_REPORT_DAYS * DAY_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `The range is at most ${MAX_TIME_REPORT_DAYS} days`,
      })
    }
    if (
      input.bucket === "hour" &&
      span > MAX_HOURLY_TIME_REPORT_DAYS * DAY_MS
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["bucket"],
        message: `Hour buckets need a range of at most ${MAX_HOURLY_TIME_REPORT_DAYS} days`,
      })
    }
  })

export const adsTimeReportInputSchema = adsTimeReportQuerySchema.safeExtend({
  workspaceId: zodBigintAsString(),
})
export type AdsTimeReportInput = z.input<typeof adsTimeReportInputSchema>

const networkCountSchema = z.object({
  network: contactActivityAdProviders
    .nullable()
    .describe("The ad network; null when the click did not say."),
  count: z.number().int(),
})

const metricsShape = {
  conversationsFromAds: z
    .array(networkCountSchema)
    .nullable()
    .describe(
      "Conversations started from an ad click, by network (networks with none are left out). Includes clicks whose ad is unknown. Null when the period is not fully counted.",
    ),
  organicConversations: z
    .number()
    .int()
    .nullable()
    .describe(
      "Conversations started with no ad click. Null when the period is not fully counted or `network` is set.",
    ),
  allConversations: z
    .number()
    .int()
    .nullable()
    .describe(
      "Ad and organic conversations. Null when the period is not fully counted or `network` is set.",
    ),
  phonesFromAds: z
    .number()
    .int()
    .nullable()
    .describe(
      "Phone numbers captured from conversations credited to an ad, counted by `phoneCountMode`. Null when the period is not fully counted.",
    ),
  coverage: z
    .object({
      countedSince: z.iso
        .datetime()
        .nullable()
        .describe(
          "When counting started; null before any conversation was counted.",
        ),
      complete: z
        .boolean()
        .describe(
          "False when the period starts before `countedSince` or before the 25 months facts are kept: its numbers are null (shown as unknown), never 0.",
        ),
    })
    .describe("Whether the period lies fully inside the counted time."),
}

const metricsSchema = z.object(metricsShape)
export type AdsTimeReportMetrics = z.infer<typeof metricsSchema>

export const adsTimeReportSchema = z.object({
  timezone: z
    .string()
    .describe("The workspace timezone the buckets are cut in."),
  phoneCountMode: adsPhoneCountModes.describe(
    "How `phonesFromAds` was counted.",
  ),
  countedSince: z.iso
    .datetime()
    .nullable()
    .describe("When counting started; nothing before it was counted."),
  provisionalSince: z.iso
    .datetime()
    .describe(
      "Numbers after this instant can still grow: a click can be detected up to 72 hours late. Imported chat history can also change older conversations.",
    ),
  buckets: z
    .array(
      metricsSchema.extend({
        start: z.iso.datetime().describe("Inclusive start, as a UTC instant."),
        end: z.iso.datetime().describe("Exclusive end, as a UTC instant."),
      }),
    )
    .describe("Oldest first."),
  totals: metricsSchema.describe(
    "The whole range. Conversations and phones per message are the sum of the buckets; distinct phones (per ad click or per contact) are counted over the whole range on their own, so a contact in two buckets is one.",
  ),
})
export type AdsTimeReport = z.infer<typeof adsTimeReportSchema>
