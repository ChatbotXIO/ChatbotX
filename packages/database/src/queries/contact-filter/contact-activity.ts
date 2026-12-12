import { type AnyColumn, type SQL, sql } from "drizzle-orm"
import { env } from "../../keys"
import { operatorTypes } from "../../partials"
import {
  CONTACT_ACTIVITY_FILTERS,
  type ContactActivityFilterConfig,
  type ContactActivityFilterField,
  type ContactActivityMatch,
  type ContactActivityReference,
  parseContactActivityReferences,
  UNSCOPED_PARENT_REFERENCE_ID,
} from "../../partials/contact-activity"
import {
  contactActivityModel,
  contactKeywordMessageModel,
  contactStateModel,
} from "../../schema"
import { escapeLikePattern } from "../../utils"
import { existsWhere } from "./exists"
import { resolveTimestamptzComparison } from "./predicates"
import type { ContactWhere, RawTable } from "./types"

// A saved condition that cannot be evaluated (unknown operator, malformed id,
// no workspace, kill switch off) must fail CLOSED. Returning `{}` would drop it
// from an AND group and silently widen the audience to everyone the other
// conditions match.
const matchesNobody: ContactWhere = { RAW: () => sql`FALSE` }

const referenceInList = (
  config: ContactActivityFilterConfig,
  references: ContactActivityReference[],
): SQL =>
  config.parentScoped
    ? sql`(a."parentReferenceId", a."referenceId") IN (${sql.join(
        references.map(
          (reference) =>
            sql`(${reference.parentReferenceId}::bigint, ${reference.referenceId}::bigint)`,
        ),
        sql`, `,
      )})`
    : sql`a."parentReferenceId" = ${UNSCOPED_PARENT_REFERENCE_ID}::bigint AND a."referenceId" = ANY(ARRAY[${sql.join(
        references.map((reference) => sql`${reference.referenceId}::bigint`),
        sql`, `,
      )}]::bigint[])`

const NEGATIVE_OPERATORS = new Set<string>([
  operatorTypes.enum.notIn,
  operatorTypes.enum.ne,
])
const POSITIVE_OPERATORS = new Set<string>([
  operatorTypes.enum.in,
  operatorTypes.enum.eq,
])

/** Whether the activity-backed filters are enabled (kill switch). */
export const isContactActivityFiltersEnabled = (): boolean =>
  env.CONTACT_ACTIVITY_FILTERS_ENABLED

const activityFiltersEnabled = (workspaceId: string | undefined): boolean =>
  Boolean(workspaceId) && isContactActivityFiltersEnabled()

/** One activity-backed field and the references wanted there. */
export type ContactActivityExistsClause = {
  config: ContactActivityFilterConfig
  /**
   * Absent = any activity of the field's type; an empty list matches nothing.
   */
  references?: ContactActivityReference[]
}

type ContactActivityExistsInput = {
  workspaceId: string
  /** The contact whose activity is read: a column of the outer query. */
  contactId: AnyColumn
  /** One field for a contact filter; several for a source filter (pages and parameters). */
  clauses: ContactActivityExistsClause[]
  /**
   * `any` = the contact has at least one reference of at least one clause;
   * clauses of the same activity type share one `EXISTS`. `all` = one
   * `EXISTS` per distinct reference, so the contact must have every one.
   */
  match?: ContactActivityMatch
  /** The exact complement (`NOT EXISTS`). */
  negate?: boolean
}

/** What one `EXISTS` looks for: a reference type and, when given, the references of it. */
const clauseCondition = ({
  config,
  references,
}: ContactActivityExistsClause): SQL => {
  const referenceType = sql`a."referenceType" = ${config.referenceType}::"contactActivityReferenceType"`
  return references
    ? sql`${referenceType}
      AND ${referenceInList(config, references)}`
    : referenceType
}

/** One `EXISTS` for clauses of one activity type: the contact has activity matching any of them. */
const existsOfActivityType = (
  { workspaceId, contactId }: ContactActivityExistsInput,
  clauses: ContactActivityExistsClause[],
): SQL => {
  const conditions = clauses.map(clauseCondition)
  return sql`EXISTS (SELECT 1
    FROM ${contactActivityModel} a
    WHERE a."workspaceId" = ${workspaceId}::bigint
      AND a."contactId" = ${contactId}
      AND a."activityType" = ${clauses[0]?.config.activityType}::"contactActivityType"
      AND ${
        conditions.length === 1
          ? conditions[0]
          : sql`(${sql.join(
              conditions.map((condition) => sql`(${condition})`),
              sql` OR `,
            )})`
      })`
}

/** Clauses of one field with one reference each: `all` needs every reference of every clause. */
const singleReferenceClauses = (
  clauses: ContactActivityExistsClause[],
): ContactActivityExistsClause[] =>
  clauses.flatMap(({ config, references }) =>
    references
      ? references.map((reference) => ({ config, references: [reference] }))
      : [{ config }],
  )

/** The clauses of each activity type, in the order the types first appear. */
const groupByActivityType = (
  clauses: ContactActivityExistsClause[],
): ContactActivityExistsClause[][] =>
  Array.from(Map.groupBy(clauses, ({ config }) => config.activityType).values())

/**
 * The one reader of the activity store: a contact's activity of one or more
 * fields, narrowed to references, as an `EXISTS` expression. Fails closed
 * (`FALSE`) when the read-side kill switch is off or nothing can match: no
 * clause, or, for `all`, a clause with an empty references list. With `any`
 * a clause with an empty references list is left out, as a `FALSE`
 * alternative would be. A clause with no `references` at all matches any
 * activity of its type. The
 * subquery carries a parameterized `workspaceId =`, so Postgres prunes to the
 * workspace's single partition, and the contact lookup runs on the primary
 * key; the reverse reference index serves it when the planner starts from the
 * references instead.
 */
export const buildContactActivityExistsSql = (
  input: ContactActivityExistsInput,
): SQL => {
  const { clauses, match = "any", negate = false } = input
  const isEmpty = ({ references }: ContactActivityExistsClause): boolean =>
    references?.length === 0
  const wanted = clauses.filter((clause) => !isEmpty(clause))
  if (
    !isContactActivityFiltersEnabled() ||
    wanted.length === 0 ||
    (match === "all" && wanted.length < clauses.length)
  ) {
    return sql`FALSE`
  }

  const groups =
    match === "all"
      ? singleReferenceClauses(wanted).map((clause) => [clause])
      : groupByActivityType(wanted)
  const exists = groups.map((group) => existsOfActivityType(input, group))
  const combined = sql.join(exists, match === "all" ? sql` AND ` : sql` OR `)
  if (exists.length === 1) {
    return negate ? sql`NOT ${combined}` : combined
  }
  return negate ? sql`NOT (${combined})` : sql`(${combined})`
}

/**
 * Executed Flow / Step, Keywords Received, Completed WhatsApp Flows and the four
 * Email phases, all generated from `CONTACT_ACTIVITY_FILTERS`. Every operator is
 * an existence test on the contact's activity rows; the negatives are the exact
 * `NOT EXISTS` complement, so a contact with no history at all matches them.
 */
export const buildContactActivityWhere = (
  field: ContactActivityFilterField,
  operator: string,
  value: unknown,
  workspaceId: string | undefined,
): ContactWhere => {
  if (!workspaceId) {
    return matchesNobody
  }

  const config = CONTACT_ACTIVITY_FILTERS[field]
  const exists = (
    contactId: AnyColumn,
    references?: ContactActivityReference[],
    negate = false,
  ): SQL =>
    buildContactActivityExistsSql({
      workspaceId,
      contactId,
      clauses: [{ config, references }],
      negate,
    })

  if (operator === operatorTypes.enum.isEmpty) {
    return { RAW: (table: RawTable) => exists(table.id, undefined, true) }
  }
  if (operator === operatorTypes.enum.isNotEmpty) {
    return { RAW: (table: RawTable) => exists(table.id) }
  }
  if (!(POSITIVE_OPERATORS.has(operator) || NEGATIVE_OPERATORS.has(operator))) {
    return matchesNobody
  }

  const references = parseContactActivityReferences(config, value)
  if (!references) {
    return matchesNobody
  }
  return {
    RAW: (table: RawTable) =>
      exists(table.id, references, NEGATIVE_OPERATORS.has(operator)),
  }
}

const MAX_SENT_MESSAGE_LENGTH = 1000

/**
 * Positive text predicates over the pre-normalized message. `eq` and
 * `startsWith` hit the `text_pattern_ops` btree, `contains` and `endsWith` the
 * trigram index. The caller wraps negatives in NOT EXISTS.
 */
const SENT_MESSAGE_PREDICATES: Record<
  string,
  (needle: string, normalizedText: SQL) => SQL
> = {
  [operatorTypes.enum.eq]: (needle, text) => sql`${text} = ${needle}`,
  [operatorTypes.enum.startsWith]: (needle, text) =>
    sql`${text} LIKE ${`${escapeLikePattern(needle)}%`}`,
  [operatorTypes.enum.contains]: (needle, text) =>
    sql`${text} LIKE ${`%${escapeLikePattern(needle)}%`}`,
  [operatorTypes.enum.endsWith]: (needle, text) =>
    sql`${text} LIKE ${`%${escapeLikePattern(needle)}`}`,
}

/** Negative operator -> the positive predicate it is the complement of. */
const SENT_MESSAGE_NEGATIONS: Record<string, string> = {
  [operatorTypes.enum.ne]: operatorTypes.enum.eq,
  [operatorTypes.enum.notContains]: operatorTypes.enum.contains,
}

/**
 * "Sent message": the full text of the contact's inbound messages that matched
 * a keyword rule, compared accent- and case-insensitively against the same
 * normalized form the writer stores.
 */
export const buildSentMessageWhere = (
  operator: string,
  value: unknown,
  workspaceId: string | undefined,
  normalize: (text: string) => string,
): ContactWhere => {
  if (!(workspaceId && activityFiltersEnabled(workspaceId))) {
    return matchesNobody
  }

  const anyMessage = (contactId: unknown) => sql`SELECT 1
    FROM ${contactKeywordMessageModel} m
    WHERE m."workspaceId" = ${workspaceId}::bigint
      AND m."contactId" = ${contactId}`

  if (operator === operatorTypes.enum.isEmpty) {
    return existsWhere((contactId) => anyMessage(contactId), true)
  }
  if (operator === operatorTypes.enum.isNotEmpty) {
    return existsWhere((contactId) => anyMessage(contactId))
  }

  const negated = operator in SENT_MESSAGE_NEGATIONS
  const predicate =
    SENT_MESSAGE_PREDICATES[SENT_MESSAGE_NEGATIONS[operator] ?? operator]
  if (
    !predicate ||
    typeof value !== "string" ||
    value.length > MAX_SENT_MESSAGE_LENGTH
  ) {
    return matchesNobody
  }

  // Judged after normalizing: text made only of combining marks is blank once
  // folded, and `LIKE '%%'` would match every contact that has any message.
  const needle = normalize(value).trim()
  if (needle === "") {
    return matchesNobody
  }
  return existsWhere(
    (contactId) => sql`${anyMessage(contactId)}
      AND ${predicate(needle, sql`m."normalizedText"`)}`,
    negated,
  )
}

/** Negative date operator -> the positive window it is the complement of. */
const LAST_DELIVERED_NEGATIONS: Record<string, string> = {
  [operatorTypes.enum.ne]: operatorTypes.enum.eq,
  [operatorTypes.enum.notBetween]: operatorTypes.enum.isBetween,
}

/**
 * "Last Delivered": the contact's latest confirmed delivery. A contact with no
 * `ContactState` row has no value, so the null-safe negatives (`ne`,
 * `notBetween`) are `NOT EXISTS` of their positive window and include them.
 */
export const buildLastDeliveredWhere = (
  operator: string,
  value: unknown,
  workspaceId: string | undefined,
  timezone: string,
): ContactWhere => {
  if (!(workspaceId && activityFiltersEnabled(workspaceId))) {
    return matchesNobody
  }

  const hasValue = (contactId: unknown) => sql`SELECT 1
    FROM ${contactStateModel} s
    WHERE s."workspaceId" = ${workspaceId}::bigint
      AND s."contactId" = ${contactId}
      AND s."lastDeliveredAt" IS NOT NULL`

  if (operator === operatorTypes.enum.isEmpty) {
    return existsWhere((contactId) => hasValue(contactId), true)
  }
  if (operator === operatorTypes.enum.isNotEmpty) {
    return existsWhere((contactId) => hasValue(contactId))
  }

  const negated = operator in LAST_DELIVERED_NEGATIONS
  const render = resolveTimestamptzComparison(
    LAST_DELIVERED_NEGATIONS[operator] ?? operator,
    value,
    timezone,
  )
  if (!render) {
    return matchesNobody
  }
  return existsWhere(
    (contactId) => sql`${hasValue(contactId)}
      AND ${render(sql`s."lastDeliveredAt"`)}`,
    negated,
  )
}
