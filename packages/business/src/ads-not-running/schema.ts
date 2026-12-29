import { advertisingNetworks } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { campaignTreeLevels } from "../ads-campaign-tree/schema"
import { syncHealthStates } from "../ads-sync/schema"

/** The largest id the database holds (bigint): a bigger one is a 4xx, not a database error. */
const ID_PATTERN = /^\d{1,19}$/
const MAX_BIGINT = 9_223_372_036_854_775_807n

export const explainNotRunningInputSchema = z.object({
  level: campaignTreeLevels.describe(
    "What `id` is: a `campaign`, an `adSet` (a Google ad group) or an `ad`.",
  ),
  id: z
    .string()
    .regex(ID_PATTERN)
    .refine(
      (value) => ID_PATTERN.test(value) && BigInt(value) <= MAX_BIGINT,
      "Out of range",
    )
    .describe(
      "Our `id` of the object, as `ads.listCampaignTree` returns it. An id of another workspace is a 404.",
    ),
})
export type ExplainNotRunningInput = z.infer<
  typeof explainNotRunningInputSchema
>

/** Where in the account a reason comes from. */
export const notRunningSourceLevels = z.enum([
  "account",
  "campaign",
  "adSet",
  "ad",
])
export type NotRunningSourceLevel = z.infer<typeof notRunningSourceLevels>

/**
 * Every cause we can name from what a sync stored. A code is ours, never a
 * network word; the person-facing text and the advice are keyed by it.
 */
export const notRunningReasonCodes = z.enum([
  // The object (or one above it) is gone from delivery.
  "deleted",
  "archived",
  "unlisted",
  // Switches.
  "switchedOff",
  "pausedAbove",
  "childrenOff",
  // Review.
  "rejected",
  "inReview",
  "partlyApproved",
  "hasIssues",
  "billingInfoMissing",
  // Account.
  "accountDisabled",
  "accountClosed",
  "accessLost",
  "balanceTooLow",
  // Schedule and budget.
  "notStarted",
  "ended",
  "budgetUsedUp",
  // Notes that do not stop delivery.
  "learning",
  "budgetLimited",
  // Our copy.
  "syncStale",
  "noStoredDetail",
])
export type NotRunningReasonCode = z.infer<typeof notRunningReasonCodes>

export const notRunningSeverities = z.enum(["blocking", "warning", "info"])
export type NotRunningSeverity = z.infer<typeof notRunningSeverities>

export const notRunningReasonSchema = z.object({
  code: notRunningReasonCodes,
  severity: notRunningSeverities.describe(
    "`blocking`: the object cannot deliver while this holds. `warning`: it may deliver only in part, or what we show may be out of date. `info`: a note that does not stop delivery.",
  ),
  source: z
    .object({
      level: notRunningSourceLevels,
      name: z.string().nullable(),
    })
    .nullable()
    .describe(
      "The object the reason is about (the object itself, a campaign or ad set above it, or the ad account); null for a reason about our copy.",
    ),
  date: z
    .string()
    .nullable()
    .describe("The start or end date for `notStarted` and `ended`, if stored."),
  syncHealth: syncHealthStates
    .nullable()
    .describe("The account's sync health, for `syncStale` only."),
})
export type NotRunningReason = z.infer<typeof notRunningReasonSchema>

export const explainNotRunningOutputSchema = z.object({
  id: z.string(),
  level: campaignTreeLevels,
  network: advertisingNetworks,
  name: z.string().nullable(),
  verdict: z
    .enum(["notDelivering", "noReasonFound"])
    .describe(
      "`notDelivering`: at least one `blocking` reason. `noReasonFound`: nothing stored stops it (it may be delivering); `reasons` may still hold warnings and notes.",
    ),
  reasons: z
    .array(notRunningReasonSchema)
    .describe(
      "Most important first: gone or archived, the object's own switch and what is above it, review, the ad account, schedule, budget, then notes and the state of our copy.",
    ),
  evaluatedAt: z
    .string()
    .describe(
      "When the schedule was checked (now). Every other reason is what the stored copy says, as of `lastSyncedAt`.",
    ),
  lastSyncedAt: z
    .string()
    .nullable()
    .describe(
      "The oldest time a sync saw the object or the campaign and ad set above it: the reasons about them are as of then. Null if one was never seen.",
    ),
})
export type ExplainNotRunningOutput = z.infer<
  typeof explainNotRunningOutputSchema
>
