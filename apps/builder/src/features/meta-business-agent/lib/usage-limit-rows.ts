import {
  BUDGET_UNITS,
  BUDGET_WINDOW_DAYS,
  BUDGET_WINDOWS,
  spanInDays,
} from "@chatbotx.io/business/meta-business-agent/constants"
import type { z } from "zod"
import type { budgetResource, updateBudgetShape } from "../schema/budget"

export type BudgetUnit = (typeof BUDGET_UNITS)[number]
export type BudgetWindow = (typeof BUDGET_WINDOWS)[number]
type BudgetResource = z.infer<typeof budgetResource>
type AvailableBudgets = Extract<BudgetResource, { state: "available" }>
export type BudgetInputs = z.input<
  z.ZodObject<typeof updateBudgetShape>
>["budgets"]

/** One limit as the form holds it: the numbers and dates stay text until saved. */
export type LimitRow = {
  /** React key: the budget's id, or a local key until Meta gives it one. */
  key: string
  id: string | null
  unit: BudgetUnit
  window: BudgetWindow
  limit: string
  startDate: string
  endDate: string
}

export type LimitRowIssue =
  | "limitInvalid"
  | "periodIncomplete"
  | "periodOrder"
  | "periodTooLong"
  | "duplicate"

const WHOLE_NUMBER = /^\d+$/

export const isBudgetUnit = (value: unknown): value is BudgetUnit =>
  BUDGET_UNITS.some((unit) => unit === value)

export const isBudgetWindow = (value: unknown): value is BudgetWindow =>
  BUDGET_WINDOWS.some((window) => window === value)

export const rowsFromBudgets = (
  budgets: AvailableBudgets["budgets"],
): LimitRow[] =>
  budgets.map((budget) => ({
    key: budget.id,
    id: budget.id,
    unit: budget.unit,
    window: budget.window,
    limit: String(budget.limit),
    startDate: budget.startDate ?? "",
    endDate: budget.endDate ?? "",
  }))

export const newRow = (key: string): LimitRow => ({
  key,
  id: null,
  unit: "aiReplies",
  window: "1d",
  limit: "",
  startDate: "",
  endDate: "",
})

export const parseLimit = (limit: string): number | null => {
  const value = Number(limit.trim())
  return WHOLE_NUMBER.test(limit.trim()) &&
    Number.isSafeInteger(value) &&
    value >= 1
    ? value
    : null
}

const sameLimit = (left: LimitRow, right: LimitRow) =>
  left.unit === right.unit &&
  left.window === right.window &&
  left.startDate === right.startDate &&
  left.endDate === right.endDate

/** Meta's rules repeated locally so the form can show the problem next to its row. */
export const rowIssue = (
  row: LimitRow,
  earlier: readonly LimitRow[],
): LimitRowIssue | null => {
  if (parseLimit(row.limit) === null) {
    return "limitInvalid"
  }
  if (Boolean(row.startDate) !== Boolean(row.endDate)) {
    return "periodIncomplete"
  }
  if (row.startDate && row.endDate) {
    if (row.endDate < row.startDate) {
      return "periodOrder"
    }
    if (
      spanInDays(row.startDate, row.endDate) > BUDGET_WINDOW_DAYS[row.window]
    ) {
      return "periodTooLong"
    }
  }
  return earlier.some((other) => sameLimit(other, row)) ? "duplicate" : null
}

/** What `updateBudget` takes: dates are left out when empty, never null. */
export const toBudgetInputs = (rows: readonly LimitRow[]): BudgetInputs =>
  rows.flatMap((row) => {
    const limit = parseLimit(row.limit)
    return limit === null
      ? []
      : [
          {
            ...(row.id ? { id: row.id } : {}),
            unit: row.unit,
            window: row.window,
            limit,
            ...(row.startDate ? { startDate: row.startDate } : {}),
            ...(row.endDate ? { endDate: row.endDate } : {}),
          },
        ]
  })

/** Two lists with the same signature hold the same limits. */
export const rowsSignature = (rows: readonly LimitRow[]) =>
  JSON.stringify(
    rows.map(({ id, unit, window, limit, startDate, endDate }) => [
      id,
      unit,
      window,
      limit.trim(),
      startDate,
      endDate,
    ]),
  )
