import { contactActivityAdProviders } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import { entityStatusCodes } from "./schema"
import { parseRatio } from "./spend-guard"

/** An amount in major units of the ad account's currency, as text: never a float. Decimals the currency does not carry are refused later (`invalidAmount`), never rounded. */
const amountText = z
  .string()
  .trim()
  .regex(/^\d{1,15}(\.\d{1,6})?$/, "A plain decimal such as 50 or 12.50")

export const entityChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rename"),
    name: z.string().trim().min(1).max(400).describe("The new name."),
  }),
  z.object({
    kind: z.literal("budget"),
    amount: amountText.describe(
      "The new budget in major units of the ad account's currency (`12.50`; a currency without decimals, such as VND or JPY, takes whole numbers). It keeps the kind it has (daily stays daily, lifetime stays lifetime) and is changed where it is set: on the campaign when the campaign has the budget, on the ad set when the ad set has it.",
    ),
  }),
  z.object({
    kind: z.literal("spendCap"),
    amount: amountText.describe(
      "The campaign's new spend cap (the most it will spend in total) in major units of the ad account's currency. To remove a cap use `removeSpendCap`.",
    ),
  }),
  z.object({
    kind: z.literal("removeSpendCap"),
  }),
])
export type EntityChange = z.infer<typeof entityChangeSchema>

/**
 * The field a history row names. A budget is `dailyBudget` or `lifetimeBudget`
 * (a daily 500 is never the lifetime 500 a recovery reads back).
 */
export type EntityChangeField =
  | "name"
  | "budget" // only on a request refused before its object was read
  | "dailyBudget"
  | "lifetimeBudget"
  | "spendCap"

/** The public name of a field: both budgets are `budget` (with their `period`). */
export const publicFieldOf = (field: EntityChangeField) =>
  field === "dailyBudget" || field === "lifetimeBudget" ? "budget" : field

/** The field before the live read decides a budget's period. */
export const requestedFieldOf = (
  change: EntityChange,
): "name" | "budget" | "spendCap" => {
  switch (change.kind) {
    case "rename":
      return "name"
    case "budget":
      return "budget"
    case "spendCap":
    case "removeSpendCap":
      return "spendCap"
    default:
      return change satisfies never
  }
}

/** The target as history stores it: the name, a decimal amount, or `none` for a removed cap. */
export const NO_SPEND_CAP = "none"

const entityChangeTarget = z.object({
  network: contactActivityAdProviders.describe(
    "The ad network. Only `meta` changes names, budgets and spend caps today; any other network answers `notSupported`.",
  ),
  level: adsLevels.describe(
    "The object's level. Rename: campaign, ad set or ad. Budget: a campaign or an ad set (where the budget is set). Spend cap: a campaign.",
  ),
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe(
      "The network's id of the object, as `ads.getAttributedAds` returns it. It must belong to an ad account the workspace's own connections reach.",
    ),
  change: entityChangeSchema.describe(
    "What to change: `kind` is `rename` (with `name`), `budget` (with `amount`), `spendCap` (with `amount`) or `removeSpendCap`.",
  ),
})

export const previewChangeInputSchema = entityChangeTarget
export type PreviewChangeInput = z.infer<typeof previewChangeInputSchema>

export const updateEntityInputSchema = entityChangeTarget
  .extend({
    expected: z
      .string()
      .max(512)
      .optional()
      .describe(
        "The value you saw (`current` of the preview; `none` for no spend cap): the change is refused with `stale` if the object holds another value now. Required for a budget or spend cap change; for a rename, left out, nothing is compared.",
      ),
    previewToken: z
      .string()
      .max(128)
      .optional()
      .describe(
        "The `previewToken` of `ads.previewChange` for exactly this input: required for a budget or spend cap change (valid 10 minutes, works once). A rename needs none.",
      ),
    confirmSpend: z
      .boolean()
      .optional()
      .describe(
        "Set true only after a person confirmed a spend warning of the preview (a budget far above its value now or 24 hours ago, or removing a spend cap); without it such a change is refused with `confirmSpendRequired`.",
      ),
  })
  .refine(
    (input) => input.change.kind === "rename" || input.expected !== undefined,
    {
      message:
        "`expected` (the preview's `current`) is required for a budget or spend cap change",
      path: ["expected"],
    },
  )
export type UpdateEntityInput = z.infer<typeof updateEntityInputSchema>

/** Why a change was refused or could not be confirmed: the status codes plus the ones only a field change has. */
export const entityChangeCodes = z.enum([
  ...entityStatusCodes.options,
  "previewRequired",
  "stale",
  "confirmSpendRequired",
  "aboveMaximum",
  "maximumUnverifiable",
  "belowSpendFloor",
  "invalidAmount",
  "budgetOnCampaign",
  "budgetOnAdSets",
])
export type EntityChangeCode = z.infer<typeof entityChangeCodes>

export const entityChangeResultSchema = z.object({
  id: z.string(),
  outcome: z
    .enum(["updated", "unchanged", "rejected", "unverified"])
    .describe(
      "`updated`: changed and the network's read-back shows it; `unchanged`: the object already held it (nothing was sent); `rejected`: nothing was changed (`code`); `unverified`: the change may or may not have been made, look at the object before trying again.",
    ),
  field: z.enum(["name", "budget", "spendCap"]),
  period: z
    .enum(["daily", "lifetime"])
    .nullable()
    .describe("For a budget: the kind it keeps; null otherwise."),
  adAccountId: z.string().nullable(),
  before: z
    .string()
    .nullable()
    .describe(
      "The value read just before sending (`none` for no spend cap); null when nothing was read.",
    ),
  after: z
    .string()
    .nullable()
    .describe(
      "The value read back afterwards; null when it was not read. Never a guess.",
    ),
  code: entityChangeCodes.optional(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
})
export type EntityChangeResult = z.infer<typeof entityChangeResultSchema>

export const updateEntityOutputSchema = z.object({
  result: entityChangeResultSchema,
})
export type UpdateEntityOutput = z.infer<typeof updateEntityOutputSchema>

export const spendWarnings = z.enum([
  "overRatio",
  "overRatioOfDayAgo",
  "capRemoved",
])

export const previewChangeOutputSchema = z.object({
  id: z.string(),
  field: z.enum(["name", "budget", "spendCap"]),
  adAccountId: z.string().nullable(),
  currency: z.string().nullable(),
  current: z
    .string()
    .nullable()
    .describe(
      "What the object holds now, read live from the network (pass it back as `expected`).",
    ),
  target: z.string().nullable(),
  period: z
    .enum(["daily", "lifetime"])
    .nullable()
    .describe("For a budget: the kind it keeps."),
  minimumBudget: z
    .string()
    .nullable()
    .describe(
      "For a lowered lifetime budget: the least the network accepts (110% of what is spent); null otherwise.",
    ),
  warnings: z
    .array(spendWarnings)
    .describe(
      "Spend warnings: the change needs `confirmSpend: true` (a person typing the new amount in the builder).",
    ),
  refused: entityChangeCodes
    .nullable()
    .describe(
      "Why it would be refused (nothing is sent); null when it can be applied. No token is issued then.",
    ),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
  previewToken: z
    .string()
    .nullable()
    .describe("Pass it to `ads.updateEntity`; null when refused."),
  expiresInSeconds: z.number().int().nullable(),
})
export type PreviewChangeOutput = z.infer<typeof previewChangeOutputSchema>

const ratioText = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, "A ratio such as 2 or 1.5")
  .refine((text) => parseRatio(text) !== null, "At least 1")
const maximumText = z.string().regex(/^\d{1,15}(\.\d{1,6})?$/)
const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, "A currency code such as USD")

export const spendGuardRailsSchema = z.object({
  warningRatio: ratioText.describe(
    "A budget raise above this many times the budget now, or the budget 24 hours ago, needs a confirmation (`2` by default, at least 1).",
  ),
  isDefaultRatio: z.boolean(),
  maximums: z
    .record(currencyCode, maximumText)
    .describe(
      "Per currency, the largest DAILY budget anyone may set (a lifetime budget is compared per remaining day). Nobody can confirm past it. Empty by default: no enforced maximum.",
    ),
})
export type SpendGuardRails = z.infer<typeof spendGuardRailsSchema>

export const setSpendGuardRailsInputSchema = z.object({
  warningRatio: ratioText
    .nullable()
    .optional()
    .describe(
      "`null` returns to the default (2); left out keeps the saved one.",
    ),
  maximums: z
    .record(currencyCode, maximumText.nullable())
    .optional()
    .describe(
      "A currency set to a decimal replaces its maximum; `null` removes it; a currency left out keeps its own.",
    ),
})
export type SetSpendGuardRailsInput = z.infer<
  typeof setSpendGuardRailsInputSchema
>
