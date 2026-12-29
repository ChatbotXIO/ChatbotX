import { z } from "zod"
import {
  amountText,
  entityChangeCodes,
  entityChangeResultSchema,
  entityChangeSchema,
  entityChangeTarget,
  publicChangeFields,
  spendWarnings,
} from "./entity-change-schema"
import { MAX_ENTITY_IDS } from "./schema"

export const BULK_UPDATE_PROCEDURE = "ads.bulkUpdateEntities"

/** A percentage with at most two decimals: `-20`, `12.5`. */
const percentText = z
  .string()
  .trim()
  .regex(/^-?\d{1,4}(\.\d{1,2})?$/, "A signed percentage such as -20 or 12.5")

const MIN_PERCENT_BASIS_POINTS = -9000n
const MAX_PERCENT_BASIS_POINTS = 100_000n

const PERCENT_PARTS = /^(-?)(\d{1,4})(?:\.(\d{1,2}))?$/

/** A percentage as hundredths of a percent (`-12.5` is -1250n); null when it is not a percentage or lies outside -90 to 1000. */
export function percentBasisPoints(text: string): bigint | null {
  const match = PERCENT_PARTS.exec(text.trim())
  if (!match) {
    return null
  }
  const [, sign, whole, fraction = ""] = match
  const magnitude =
    BigInt(whole ?? "0") * 100n + BigInt(fraction.padEnd(2, "0"))
  const basisPoints = sign === "-" ? -magnitude : magnitude
  return basisPoints < MIN_PERCENT_BASIS_POINTS ||
    basisPoints > MAX_PERCENT_BASIS_POINTS
    ? null
    : basisPoints
}

const shiftAmount = z.number().int().min(-3650).max(3650).default(0)

export const bulkOperationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rename"),
    template: z
      .string()
      .min(1)
      .max(400)
      .describe(
        "The new name of every object, where `{name}` stands for its name now: `Spring - {name}` adds a prefix, `{name} (v2)` a suffix. Without `{name}` every object gets this same name. The result is trimmed and must be 1 to 400 characters (else `invalidTarget`).",
      ),
  }),
  z.object({
    kind: z.literal("findReplace"),
    find: z
      .string()
      .min(1)
      .max(400)
      .describe(
        "Text to look for in each name (exact, case sensitive). A name without it is left as it is (`unchanged`).",
      ),
    replace: z
      .string()
      .max(400)
      .describe("What replaces every occurrence of `find` (may be empty)."),
  }),
  z.object({
    kind: z.literal("setBudget"),
    amount: amountText.describe(
      "The same budget for every object, in major units of its ad account's currency. Each keeps its own kind (daily or lifetime), as `ads.updateEntity` does.",
    ),
  }),
  z.object({
    kind: z.literal("changeBudgetPercent"),
    percent: percentText
      .refine((text) => percentBasisPoints(text) !== null, {
        message: "Between -90 and 1000",
      })
      .describe(
        "Change every budget by this percentage of its value now: `-20` lowers by a fifth, `15.5` raises by 15.5%. Between -90 and 1000, at most two decimals. The result is rounded to the currency's smallest unit (half up); a result of zero is `invalidTarget`.",
      ),
  }),
  z.object({
    kind: z.literal("shiftSchedule"),
    edge: z
      .enum(["start", "end"])
      .describe("Which edge of each ad set's run to move."),
    days: shiftAmount.describe("Days to move it by (negative: earlier)."),
    hours: shiftAmount.describe("Hours to move it by (negative: earlier)."),
  }),
])
export type BulkOperation = z.infer<typeof bulkOperationSchema>

const entityIds = z
  .array(z.string().trim().min(1).max(64))
  .min(1)
  .max(MAX_ENTITY_IDS)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "Each id may appear once",
  })

export const previewBulkChangeInputSchema = z
  .object({
    network: entityChangeTarget.shape.network,
    level: entityChangeTarget.shape.level,
    ids: entityIds.describe(
      "Up to 50 ids of one network and level, as `ads.getAttributedAds` returns them. Each is read live; each id may appear once.",
    ),
    operation: bulkOperationSchema.describe(
      "What to do to every id: `rename` (`template`), `findReplace` (`find`, `replace`), `setBudget` (`amount`), `changeBudgetPercent` (`percent`) or `shiftSchedule` (`edge`, `days`, `hours`). Turning ads on or off is `ads.updateEntityStatus`, not this.",
    ),
  })
  .refine(
    ({ operation }) =>
      operation.kind !== "shiftSchedule" ||
      operation.days !== 0 ||
      operation.hours !== 0,
    { message: "Move by at least one day or hour", path: ["operation"] },
  )
export type PreviewBulkChangeInput = z.infer<
  typeof previewBulkChangeInputSchema
>

/** One row to apply: the change, and the value the preview saw (compared with the live one right before the send). */
export const bulkRowSchema = z.object({
  id: z.string().trim().min(1).max(64),
  change: entityChangeSchema,
  expected: z
    .string()
    .max(512)
    .describe(
      "The `current` the preview showed for this row (`none` for no spend cap or no end time): another value now is `stale` for this row.",
    ),
})
export type BulkRow = z.infer<typeof bulkRowSchema>

export const bulkPreviewRowSchema = z.object({
  id: z.string(),
  name: z.string().nullable().describe("The object's name now."),
  field: z.enum(publicChangeFields).nullable(),
  period: z.enum(["daily", "lifetime"]).nullable(),
  adAccountId: z.string().nullable(),
  currency: z.string().nullable(),
  current: z.string().nullable(),
  target: z.string().nullable(),
  warnings: z.array(spendWarnings),
  refused: entityChangeCodes
    .nullable()
    .describe(
      "Why this row would not be sent; null when it can be applied or already holds the target (`target` equals `current`).",
    ),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
})
export type BulkPreviewRow = z.infer<typeof bulkPreviewRowSchema>

export const previewBulkChangeOutputSchema = z.object({
  rows: z.array(bulkPreviewRowSchema).max(MAX_ENTITY_IDS),
  applicable: z
    .array(bulkRowSchema)
    .max(MAX_ENTITY_IDS)
    .describe(
      "The rows that can be applied, exactly as `ads.bulkUpdateEntities` takes them as `rows`. Pass them unchanged with the `previewToken` (leave a row out to skip it: the token is then refused, preview again).",
    ),
  previewToken: z
    .string()
    .nullable()
    .describe(
      "Pass it to `ads.bulkUpdateEntities` with `applicable` (10 minutes, works once, bound to this workspace, this caller and exactly these rows); null when no row can be applied.",
    ),
  expiresInSeconds: z.number().int().nullable(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
})
export type PreviewBulkChangeOutput = z.infer<
  typeof previewBulkChangeOutputSchema
>

export const bulkUpdateEntitiesInputSchema = z.object({
  network: entityChangeTarget.shape.network,
  level: entityChangeTarget.shape.level,
  rows: z
    .array(bulkRowSchema)
    .min(1)
    .max(MAX_ENTITY_IDS)
    .describe(
      "The `applicable` rows of `ads.previewBulkChange`, unchanged, in order. Two rows that change the same value of the same object are both refused when their changes differ, and the second is refused when they are equal (`conflictingTargets`): an object is changed once per call.",
    ),
  previewToken: z
    .string()
    .max(128)
    .describe(
      "The `previewToken` of `ads.previewBulkChange` for exactly these rows. Every bulk change needs one, a rename too.",
    ),
  confirmSpend: z
    .boolean()
    .optional()
    .describe(
      "Set true only after a person confirmed the spend warnings of the preview (they apply to every row that has one); a row with a warning is otherwise refused `confirmSpendRequired`. It never lifts `aboveMaximum`.",
    ),
})
export type BulkUpdateEntitiesInput = z.infer<
  typeof bulkUpdateEntitiesInputSchema
>

export const bulkUpdateEntitiesOutputSchema = z.object({
  results: z
    .array(entityChangeResultSchema)
    .max(MAX_ENTITY_IDS)
    .describe(
      "One result per input row, in order. Rows never roll back: each says `updated`, `unchanged`, `rejected` (`code`) or `unverified` on its own.",
    ),
})
export type BulkUpdateEntitiesOutput = z.infer<
  typeof bulkUpdateEntitiesOutputSchema
>
