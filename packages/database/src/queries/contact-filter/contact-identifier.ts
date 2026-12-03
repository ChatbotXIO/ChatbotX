import {
  EXACT_MATCH_OPERATOR_SHAPES,
  type ExactMatchOperator,
  exceedsExactMatchLimits,
  isExactMatchOperator,
  NEGATIVE_EXACT_MATCH_OPERATORS,
  stringValues,
  valueContainsVariablePlaceholder,
} from "@chatbotx.io/utils/contact-filter-value-format"
import {
  CONTACT_IDENTIFIER_FILTERS,
  type ContactIdentifierFilterField,
  normalizeContactIdentifierInput,
} from "@chatbotx.io/utils/contact-identifier"
import { type AnyColumn, and, eq, inArray, type SQL, sql } from "drizzle-orm"
import { contactInboxModel, inboxModel } from "../../schema"
import { contactInboxExists } from "./exists"
import type { ContactWhere } from "./types"

// A condition that cannot be evaluated must fail CLOSED: returning `{}` would
// drop it from an AND group and widen the audience.
export const matchesNobody: ContactWhere = { RAW: () => sql`FALSE` }

type ExactMatcher = (column: AnyColumn, values: string[]) => SQL | undefined

const matchOne: ExactMatcher = (column, [value]) => eq(column, value)
const matchAny: ExactMatcher = (column, values) => inArray(column, values)
const matchNonEmpty: ExactMatcher = (column) =>
  sql`${column} IS NOT NULL AND ${column} <> ''`

// A negative operator is `NOT EXISTS` of the same match its positive twin makes
// (`NEGATIVE_EXACT_MATCH_OPERATORS`), so only the match differs here.
const OPERATOR_MATCHERS: Record<ExactMatchOperator, ExactMatcher> = {
  eq: matchOne,
  ne: matchOne,
  in: matchAny,
  notIn: matchAny,
  isNotEmpty: matchNonEmpty,
  isEmpty: matchNonEmpty,
}

/**
 * The distinct ids of a list, or `null` when any entry is not a valid id: an
 * entry that normalizes to nothing (a flow variable that resolved empty) must
 * not silently shrink an exclusion list.
 */
const normalizedValues = (
  field: ContactIdentifierFilterField,
  raw: string[],
): string[] | null => {
  const normalized = raw.map((item) =>
    normalizeContactIdentifierInput(field, item),
  )
  return normalized.every((item): item is string => item !== null)
    ? [...new Set(normalized)]
    : null
}

/**
 * One `EXISTS`/`NOT EXISTS` over `ContactInbox`: the channel and the identity
 * predicate share one subquery, so they always describe the same row. The
 * negative operators therefore also match a contact without that channel.
 */
export function buildContactIdentifierWhere(
  field: ContactIdentifierFilterField,
  operator: string,
  value: unknown,
  workspaceId: string | undefined,
): ContactWhere {
  if (!isExactMatchOperator(operator)) {
    return matchesNobody
  }
  const shape = EXACT_MATCH_OPERATOR_SHAPES[operator]
  const raw = stringValues(shape, value)
  if (!raw) {
    return matchesNobody
  }
  // An id never contains `{{`: one left here is a flow variable that did not
  // resolve. Checked before normalizing, which would read digits out of its name.
  if (valueContainsVariablePlaceholder(raw)) {
    return matchesNobody
  }
  const values = normalizedValues(field, raw)
  if (
    !values ||
    (shape !== "none" && values.length === 0) ||
    exceedsExactMatchLimits(raw.length, values.length)
  ) {
    return matchesNobody
  }

  const { channel, column, kind } = CONTACT_IDENTIFIER_FILTERS[field]
  const predicate = and(
    eq(contactInboxModel.channel, channel),
    kind.excludesSourceUserIdKeyedRows
      ? sql`(${contactInboxModel.sourceUserId} IS NULL OR ${contactInboxModel.sourceId} <> ${contactInboxModel.sourceUserId})`
      : undefined,
    workspaceId
      ? sql`${contactInboxModel.inboxId} IN (SELECT ${inboxModel.id} FROM ${inboxModel} WHERE ${inboxModel.workspaceId} = ${workspaceId} AND ${inboxModel.channel} = ${channel})`
      : undefined,
    OPERATOR_MATCHERS[operator](contactInboxModel[column], values),
  )
  return contactInboxExists(
    predicate,
    NEGATIVE_EXACT_MATCH_OPERATORS.has(operator),
  )
}
