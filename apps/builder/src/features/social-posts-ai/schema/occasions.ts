import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { z } from "zod"

const MAX_OWN_DATE_NAME_CHARS = 60
const OWN_DATE_YEAR_MIN = 2000
const OWN_DATE_YEAR_MAX = 2100
export const UPCOMING_OCCASION_DAYS = 90

const ownDateFields = {
  day: z.number().int().min(1).max(31).describe("Day of the month, 1 to 31."),
  month: z.number().int().min(1).max(12).describe("Month, 1 to 12."),
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_OWN_DATE_NAME_CHARS)
    .describe(
      `What the date is, such as the shop's anniversary. At most ${MAX_OWN_DATE_NAME_CHARS} characters.`,
    ),
  repeatsYearly: z
    .boolean()
    .default(true)
    .describe(
      "True (default): happens every year on this month and day. False: happens once, in `year`.",
    ),
  year: z
    .number()
    .int()
    .min(OWN_DATE_YEAR_MIN)
    .max(OWN_DATE_YEAR_MAX)
    .nullish()
    .describe(
      "Needed when `repeatsYearly` is false: the year the date falls in. Ignored for a yearly date.",
    ),
}

export const listOccasionsFields = z.strictObject({})

export const ownDateResource = z.object({
  ...ownDateFields,
  id: zodBigintIdAsString(),
  repeatsYearly: z.boolean(),
  year: z.number().int().nullable(),
})

export const listOccasionsResource = z.object({
  ownDates: z
    .array(ownDateResource)
    .describe("The shop's own dates, in calendar order. At most 50."),
  upcoming: z
    .array(z.object({ date: z.string(), id: z.string(), name: z.string() }))
    .describe(
      `Every day AI may write about in the next ${UPCOMING_OCCASION_DAYS} days: the international days, the days of the workspace's country (only Vietnam has a list) and the own dates. \`date\` is YYYY-MM-DD in the workspace's time zone.`,
    ),
})

export const saveOccasionFields = z.strictObject({
  ...ownDateFields,
  id: zodBigintIdAsString()
    .optional()
    .describe(
      "Omit to add a date; send the `id` from `listOccasions` to change that date.",
    ),
})

export const deleteOccasionFields = z.strictObject({
  id: zodBigintIdAsString().describe("An `id` from `listOccasions`."),
})

export const deleteOccasionResource = z.object({
  deleted: z.literal(true),
})
