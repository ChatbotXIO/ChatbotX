import { z } from "zod"
import {
  AD_ACCOUNT_ID_MAX_LENGTH,
  adsLevels,
} from "../ads-analytics/ad-performance-report-schema"
import {
  isValidDateKey,
  MAX_ADS_ANALYTICS_RANGE_DAYS,
  rangeDays,
} from "../ads-analytics/date-range"

/** Networks a breakdown can be asked of; only Meta answers today, the others say so (`networkNotSupported`). */
export const breakdownNetworks = z.enum(["meta", "google", "tiktok"])
export type BreakdownNetwork = z.infer<typeof breakdownNetworks>

export const breakdownDimensions = z.enum([
  "age",
  "gender",
  "country",
  "placement",
  "device",
])
export type BreakdownDimension = z.infer<typeof breakdownDimensions>

const dateKeySchema = z.string().refine(isValidDateKey, {
  message: "Not a calendar day",
})

export const getBreakdownInputSchema = z
  .object({
    network: breakdownNetworks.describe(
      "The ad network. `meta` today; `google` and `tiktok` answer `coverage.unavailable` with `networkNotSupported`.",
    ),
    adAccountId: z
      .string()
      .trim()
      .min(1)
      .max(AD_ACCOUNT_ID_MAX_LENGTH)
      .describe(
        "The ad account (Meta `act_<id>` or the bare number, from `ads.listReportingAdAccounts`).",
      ),
    level: adsLevels
      .optional()
      .describe(
        "The level of the object to break down. Omit for the whole ad account. Send with `objectId`.",
      ),
    objectId: z
      .string()
      .trim()
      .regex(/^[\d~]{1,64}$/, "Not a network object id")
      .optional()
      .describe(
        "The campaign, ad set or ad (the network's own id, as `ads.updateEntityStatus` takes it). Send with `level`.",
      ),
    from: dateKeySchema.describe(
      "First day (YYYY-MM-DD) in the ad account's timezone.",
    ),
    to: dateKeySchema.describe(
      "Last day (YYYY-MM-DD, inclusive), at most 366 days from `from`.",
    ),
    dimension: breakdownDimensions.describe(
      "How to split the audience: `age`, `gender`, `country`, `placement` (platform and position) or `device`.",
    ),
  })
  .refine(
    (input) => (input.level === undefined) === (input.objectId === undefined),
    {
      message: "`level` and `objectId` are sent together or not at all",
      path: ["objectId"],
    },
  )
  .refine(
    (input) =>
      input.objectId === undefined ||
      input.network !== "meta" ||
      !input.objectId.includes("~"),
    { message: "A Meta object id is digits only", path: ["objectId"] },
  )
  .refine((input) => input.from <= input.to, {
    message: "from must be on or before to",
    path: ["to"],
  })
  .refine(
    (input) =>
      input.from > input.to ||
      rangeDays(input.from, input.to) <= MAX_ADS_ANALYTICS_RANGE_DAYS,
    { message: "The range is longer than 366 days", path: ["to"] },
  )
export type GetBreakdownInput = z.infer<typeof getBreakdownInputSchema>

export const breakdownRowSchema = z.object({
  key: z
    .string()
    .describe(
      "The row's identity in this dimension: the age range, `male`/`female`/`unknown`, the ISO country code, `<platform>/<position>`, or the device platform.",
    ),
  spend: z.string().nullable().describe("Exact decimal text, in `currency`."),
  impressions: z.number().nullable(),
  reach: z
    .number()
    .nullable()
    .describe(
      "The network's own estimated unique reach of THIS row. Rows overlap (one person is in several placements or devices): never add it up. Null when the network sent none.",
    ),
  clicks: z.number().nullable(),
  conversationsStarted: z.number().nullable(),
  leads: z.number().nullable(),
  purchases: z.number().nullable(),
})
export type BreakdownRow = z.infer<typeof breakdownRowSchema>

export const breakdownFailureReasons = z.enum([
  "notConnected",
  "reconnectRequired",
  "permissionMissing",
  "throttled",
  "providerUnavailable",
  "networkNotSupported",
])
export type BreakdownFailureReason = z.infer<typeof breakdownFailureReasons>

export const breakdownCoverageSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("complete") }),
  z.object({ state: z.literal("partial"), reason: z.literal("tooManyRows") }),
  z.object({
    state: z.literal("unavailable"),
    reason: breakdownFailureReasons,
    retryAfterSeconds: z.number().int().nonnegative().optional(),
  }),
])
export type BreakdownCoverage = z.infer<typeof breakdownCoverageSchema>

export const getBreakdownOutputSchema = z.object({
  network: breakdownNetworks,
  dimension: breakdownDimensions,
  currency: z
    .string()
    .nullable()
    .describe("The ad account's currency; null when no row came back."),
  rows: z.array(breakdownRowSchema),
  coverage: breakdownCoverageSchema.describe(
    "`complete`: every row the network has for the range. `partial`: more rows exist than one call reads. `unavailable`: nothing was read (`reason`); an empty `rows` is then NOT 'no audience'. A metric the network did not send is null, also when `complete`.",
  ),
})
export type GetBreakdownOutput = z.infer<typeof getBreakdownOutputSchema>
