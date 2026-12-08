import {
  BUDGET_SCOPES,
  BUDGET_UNITS,
  BUDGET_WINDOWS,
} from "@chatbotx.io/business/meta-business-agent/constants"
import { z } from "zod"
import { RESOURCE_ID_PATTERN } from "./knowledge"

const MAX_BUDGETS = 20
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const unitSchema = z
  .enum(BUDGET_UNITS)
  .describe(
    "What is counted. `tokens`: model usage across the whole business portfolio. `aiReplies`: AI replies in one conversation.",
  )
const windowSchema = z
  .enum(BUDGET_WINDOWS)
  .describe("The rolling window the limit applies to: 1, 7, 14 or 30 days.")
const dateField = z
  .string()
  .regex(DATE_PATTERN)
  .describe("Calendar date, YYYY-MM-DD.")

const budgetRowSchema = z.object({
  id: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .optional()
    .describe(
      "The budget's id from `getBudget`. Send it to keep that budget; omit it for a new one. A budget left out of the list is removed.",
    ),
  unit: unitSchema,
  window: windowSchema,
  limit: z
    .number()
    .int()
    .min(1)
    .describe("The most that may be used in the window, a whole number."),
  startDate: dateField.nullable().optional(),
  endDate: dateField.nullable().optional(),
})

export const updateBudgetShape = {
  expectedVersion: z
    .string()
    .min(1)
    .describe(
      "The `version` from the `getBudget` this change is based on. If the budgets changed since, the call fails with `metaBusinessAgentBudgetChanged`: reload and retry.",
    ),
  budgets: z
    .array(budgetRowSchema)
    .max(MAX_BUDGETS)
    .describe(
      "The whole list of budgets: it replaces the current one, and `[]` removes every limit. Reaching a limit stops new AI replies and hands chats to your team.",
    ),
}

const budgetRowResource = z.object({
  id: z.string(),
  unit: unitSchema,
  scope: z
    .enum(BUDGET_SCOPES)
    .describe("What the limit is shared across, set by `unit`."),
  window: windowSchema,
  limit: z.number().int(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
})

const availableBudgetsSchema = z.object({
  state: z.literal("available"),
  appliesTo: z
    .literal("businessPortfolio")
    .describe("The limits apply to every number of the business portfolio."),
  portfolioName: z.string().nullable(),
  version: z
    .string()
    .describe("Send it back as `expectedVersion` when you save."),
  budgets: z.array(budgetRowResource),
})

const unavailableBudgetsSchema = z.object({
  state: z.literal("unavailable"),
  reason: z
    .literal("portfolioUnknown")
    .describe(
      "The business portfolio of this number could not be found, so there is nothing to show or edit.",
    ),
})

export const budgetResource = z.discriminatedUnion("state", [
  availableBudgetsSchema,
  unavailableBudgetsSchema,
])

export const savedBudgetsResource = availableBudgetsSchema.extend({
  savedAsSent: z
    .boolean()
    .describe(
      "False when the budgets read back differ from what was sent: they were edited elsewhere meanwhile. Review them.",
    ),
})
