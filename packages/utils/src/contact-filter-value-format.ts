import { type OperatorType, operatorTypes } from "./custom-field"
import { datePartOf, isRealCalendarDate } from "./datetime"

/**
 * Lives here (not `@chatbotx.io/database`) so a "use client" component (e.g.
 * the contact-filter condition dialog) can validate a filter value without
 * depending on the database's query layer. `@chatbotx.io/database`'s
 * contact-filter query module re-exports this for existing backend
 * importers. Mirrors the `channelTypes` precedent in `./channel.ts`.
 */
export const NUMERIC_VALUE_PATTERN = /^-?\d+(\.\d+)?$/

export const DATETIME_VALUE_PATTERN =
  "^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])([T ]([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d{1,6})?)?(Z|[+-]([01]\\d|2[0-3]):?[0-5]\\d)?)?$"

const DATETIME_VALUE_RE = new RegExp(DATETIME_VALUE_PATTERN)

// The regex accepts day 01-31 for every month, so "2026-02-30" slips through and
// Date.parse leniently rolls it to March — but the ::timestamptz cast this feeds
// is strict and throws. Reject non-real calendar dates before they reach SQL.
export const isValidDateTimeFilterValue = (value: string): boolean =>
  DATETIME_VALUE_RE.test(value) &&
  isRealCalendarDate(datePartOf(value)) &&
  !Number.isNaN(Date.parse(value))

export const valueContainsVariablePlaceholder = (value: unknown): boolean => {
  if (value === null || value === undefined) {
    return false
  }
  if (typeof value === "string") {
    return value.includes("{{")
  }
  if (Array.isArray(value)) {
    return value.some(valueContainsVariablePlaceholder)
  }
  return false
}

/** The value an exact-match condition carries: one string, a list of strings, or nothing. */
export type FilterValueShape = "scalar" | "list" | "none"

export type OperatorValueShapes = Partial<
  Record<OperatorType, FilterValueShape>
>

/** Most values one exact-match (`in`/`notIn`) condition may carry. */
export const MAX_EXACT_MATCH_LIST_VALUES = 500

/**
 * Most entries one request may carry for such a condition, repeats included.
 * Repeats are ignored (the 500 cap counts distinct ids), but the array itself
 * must stay bounded.
 */
export const MAX_EXACT_MATCH_RAW_VALUES = MAX_EXACT_MATCH_LIST_VALUES * 5

/**
 * Whether an exact-match list is past its bounds: too many entries (repeats
 * included) or too many distinct ids. The one rule behind the editor, the flow
 * publish schema and the SQL builder.
 */
export const exceedsExactMatchLimits = (
  rawCount: number,
  distinctCount: number,
): boolean =>
  rawCount > MAX_EXACT_MATCH_RAW_VALUES ||
  distinctCount > MAX_EXACT_MATCH_LIST_VALUES

/** Operators of the exact-match fields (channel identifiers) and the value each takes. */
export const EXACT_MATCH_OPERATOR_SHAPES = {
  [operatorTypes.enum.eq]: "scalar",
  [operatorTypes.enum.ne]: "scalar",
  [operatorTypes.enum.in]: "list",
  [operatorTypes.enum.notIn]: "list",
  [operatorTypes.enum.isNotEmpty]: "none",
  [operatorTypes.enum.isEmpty]: "none",
} as const satisfies OperatorValueShapes

export type ExactMatchOperator = keyof typeof EXACT_MATCH_OPERATOR_SHAPES

export const isExactMatchOperator = (
  operator: string,
): operator is ExactMatchOperator =>
  Object.hasOwn(EXACT_MATCH_OPERATOR_SHAPES, operator)

/**
 * Operators that are the exact complement of a positive match: they also match
 * a contact that has no id on the channel at all.
 */
export const NEGATIVE_EXACT_MATCH_OPERATORS: ReadonlySet<string> = new Set([
  operatorTypes.enum.ne,
  operatorTypes.enum.notIn,
  operatorTypes.enum.isEmpty,
])

/** `Contact.id` is always present, so it has no empty operators. */
export const CONTACT_ID_OPERATOR_SHAPES = {
  [operatorTypes.enum.eq]: "scalar",
  [operatorTypes.enum.ne]: "scalar",
  [operatorTypes.enum.in]: "list",
  [operatorTypes.enum.notIn]: "list",
} as const satisfies OperatorValueShapes

/** The operators a shape map allows, in the order the map lists them. */
export const operatorsOfShapes = (
  shapes: OperatorValueShapes,
): OperatorType[] => Object.keys(shapes) as OperatorType[]

/** The shape `operator` takes in `shapes`, or `undefined` when it is not allowed. */
export const valueShapeOf = (
  shapes: OperatorValueShapes,
  operator: string,
): FilterValueShape | undefined =>
  Object.hasOwn(shapes, operator) ? shapes[operator as OperatorType] : undefined

/** The strings of a condition value, or `undefined` when it is not the shape the operator takes. */
export const stringValues = (
  shape: FilterValueShape,
  value: unknown,
): string[] | undefined => {
  if (shape === "none") {
    return []
  }
  const items = shape === "list" ? value : [value]
  return Array.isArray(items) &&
    items.every((item): item is string => typeof item === "string")
    ? items
    : undefined
}
