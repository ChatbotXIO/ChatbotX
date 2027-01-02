import { THREAD_CONTROL_CHANNELS } from "@chatbotx.io/utils/channel"
import {
  type AnyColumn,
  and,
  type db,
  inArray,
  or,
  type SQL,
  sql,
} from "../../client"
import type {
  ChannelType,
  ContactActivityFilterField,
  ContactActivityMatch,
  ContactActivityReference,
  ConversationBotCategory,
  ConversationSourcePostLiveState,
  ConversationStatus,
  InboxAiState,
  InboxDateField,
  InboxListKind,
  InboxListOrder,
  InboxPostSourceMode,
  InboxPrivateReplyStatus,
  InboxProviderAiState,
  InboxReplyState,
  InboxResolution,
  InboxTagMatch,
  OrderStatus,
  ReviewRecommendationFilter,
} from "../../partials"
import {
  CONTACT_ACTIVITY_FILTERS,
  channelTypes,
  INBOX_MEMBERSHIP_MAX_IDS,
  impliedInboxKinds,
  threadControlRoles,
} from "../../partials"
import {
  applyContactFilter,
  botStateSql,
  buildContactActivityExistsSql,
  buildContactInfoPresenceWhere,
  buildSmartKeywordWhere,
  type ContactFilterCriteriaInput,
  canonicalDmFirstRankSql,
  conversationUnreadWhere,
  conversationUnrepliedWhere,
  isCommentConversationSql,
  isDirectConversationSql,
  isReviewConversationSql,
  parseConversationAssigneeValues,
  pruneEmailPhoneFilterConditions,
  reviewIdOfConversationSourceSql,
  UNASSIGNED_ASSIGNEE_VALUE,
} from "../../queries"
import type { ConversationAssigneeSelection } from "../../queries/contact-filter/conversation-assignee"
import { resolvedTimezone } from "../../queries/date-bucket"
import {
  isOwnerEvidenceFreshSql,
  isThreadControlActiveSql,
} from "../../queries/thread-control"
import {
  contactInboxModel,
  contactModel,
  contactsToTagsModel,
  conversationModel,
  inboxModel,
  orderModel,
  reviewModel,
} from "../../schema"
import {
  type PostThreadKey,
  postThreadMatchesSql,
} from "../channel-post/comments"
import {
  hasIntelligenceFilters,
  type IntelligenceFilters,
  intelligenceSnapshotSql,
} from "../conversation-intelligence/snapshots"

type QueryWhere = Record<string, unknown>

/**
 * Position after the last row of a page; the keyset the next page resumes
 * from. `sortAt` is the value of the order's sort column on that row
 * (`lastActivityAt` for `recentActivity`, `contactRepliedAt` for
 * `waitingLongest`).
 */
export type InboxListCursor = {
  order: InboxListOrder
  sortAt: Date | null
  id: string
}

/**
 * A date range on one of the conversation's dates, optionally narrowed to a
 * window of the day. `from` is inclusive and `to` exclusive. With `hours`, a
 * date counts only when its hour of day, in `timezone`, is in
 * `[from, to)`; the window never wraps past midnight.
 */
type InboxDateRange = {
  field: InboxDateField
  from: Date
  to: Date
  hours?: { from: number; to: number; timezone: string }
}

/**
 * One activity-backed field a source filter looks at and the references it
 * wants there (see `CONTACT_ACTIVITY_FILTERS`). An empty list matches nothing.
 */
export type InboxSourceClause = {
  field: ContactActivityFilterField
  references: ContactActivityReference[]
}

/**
 * What one source filter (ads, website, private reply from a post) asks of
 * the conversation's contact: `any` clause matches, or `all` of them. Several
 * references inside a clause combine the same way.
 */
export type InboxSourceFilter = {
  match: ContactActivityMatch
  clauses: InboxSourceClause[]
}

/**
 * What the caller asked to see; every field is optional and AND-ed together.
 * Ids arrive already resolved in the workspace by the caller (see the business
 * `listInboxPage`), so this layer never re-validates them.
 */
export type InboxListFilters = IntelligenceFilters & {
  botCategory?: ConversationBotCategory
  botEnabled?: boolean | null
  assignedId?: string | null
  channel?: ChannelType
  /** The contact has a contact inbox in one of these inboxes (the same contact inbox as `channel` when both are set). */
  inboxIds?: string[]
  keyword?: string
  tags?: ConversationStatus[]
  contactFilter?: ContactFilterCriteriaInput
  kind?: InboxListKind
  replyState?: InboxReplyState
  order?: InboxListOrder
  /** Defaults to `open`, or `closed` when `tags` has `archived`. */
  resolution?: InboxResolution
  tagIds?: string[]
  tagMatch?: InboxTagMatch
  excludeTagIds?: string[]
  untagged?: boolean
  assignees?: ConversationAssigneeSelection
  hasOrder?: boolean
  orderStatuses?: OrderStatus[]
  excludeOrderStatuses?: OrderStatus[]
  /**
   * `commentThread` implies `kind=comment`. `privateReplyDm` is carried by
   * `sources` instead, so `posts` stays empty in that mode.
   */
  postSourceMode?: InboxPostSourceMode
  posts?: PostThreadKey[]
  excludePosts?: PostThreadKey[]
  /**
   * Each entry is AND-ed. The conversation must be the contact's direct chat
   * (`sourceId IS NULL`); a comment or email thread never matches. Implies
   * `kind=direct`.
   */
  sources?: InboxSourceFilter[]
  /**
   * The conversation contact's current phone field is present (`true`) or
   * null / empty (`false`). Ignored when the caller may not see email and
   * phone.
   */
  hasPhone?: boolean
  /** Same for the contact's email field. */
  hasEmail?: boolean
  /** Implies `kind=comment`. */
  orderMarked?: boolean
  /** Implies `kind=comment`. */
  privateReplyStatus?: InboxPrivateReplyStatus
  /** Implies `kind=comment`. */
  postLiveState?: ConversationSourcePostLiveState
  /** Implies `kind=direct`. */
  aiState?: InboxAiState
  /**
   * The channel provider's business AI on the contact's routing thread (see
   * `providerAiPredicate`). Implies `kind=direct`; combined with `channel` it
   * is evaluated on that channel's contact inbox only.
   */
  providerAiState?: InboxProviderAiState
  /** Implies `kind=review`: the recommendation of the thread's review (`unknown` = never received). */
  recommendation?: ReviewRecommendationFilter
  dateRange?: InboxDateRange
}

/** What the caller is allowed to see; resolved by the caller, never by the request. */
export type InboxListAccess = {
  includeEmailAndPhone: boolean
  /**
   * Extra restriction AND-ed onto the whole query (a member's chat scope on
   * the mobile API). It is appended last and never replaced by the request
   * filters, so no combination of filters can widen it.
   */
  scopeWhere?: QueryWhere
}

type InboxListOrderBy = NonNullable<
  Parameters<typeof db.query.conversationModel.findMany>[0]
>["orderBy"]

type InboxListRow = {
  id: string
  lastActivityAt: Date | null
  contactRepliedAt: Date | null
}

type InboxListOrderStrategy = {
  orderBy: InboxListOrderBy
  /** The `OR` branches that select the rows after the cursor. */
  cursorWhere: (cursor: InboxListCursor) => QueryWhere[]
  cursorOf: (row: InboxListRow) => InboxListCursor
}

const matchesNothing: QueryWhere = { RAW: () => sql`FALSE` }

/**
 * One entry per order: how rows sort, which rows follow a cursor, and the
 * cursor a row yields. Both orders end on `id` so equal keys still page
 * through every row exactly once.
 */
export const inboxListOrderStrategies: Record<
  InboxListOrder,
  InboxListOrderStrategy
> = {
  // Newest activity first, conversations without activity last. Spelled
  // exactly as the `Conversation_workspaceId_lastActivityAt_id_idx` index is
  // (`"lastActivityAt" DESC NULLS LAST, "id" DESC NULLS LAST`, rebuilt that way
  // by 20261211120100_inbox_filters_conversation_marker_indexes: the original
  // migration made it a bare `DESC`, which is NULLS FIRST), not with a leading
  // `lastActivityAt IS NULL` key that no index can produce. A planner reads an
  // index as sorted only when each column's direction AND null placement match
  // the ORDER BY, and `id` is NOT NULL but that is not used to relax the match,
  // so the NULLS clause on `id` is spelled too. The rows then come off the index
  // already sorted and the LIMIT stops the walk.
  recentActivity: {
    orderBy: (table, { sql: orderSql }) => [
      orderSql`${table.lastActivityAt} DESC NULLS LAST`,
      orderSql`${table.id} DESC NULLS LAST`,
    ],
    cursorWhere: (cursor) =>
      cursor.sortAt
        ? [
            { lastActivityAt: { lt: cursor.sortAt } },
            { lastActivityAt: { isNull: true } },
            {
              // Explicit `eq`: drizzle's relational filter reads a bare Date
              // as an empty operator object and drops it, leaving
              // `id < cursor.id`.
              lastActivityAt: { eq: cursor.sortAt },
              id: { lt: cursor.id },
            },
          ]
        : [{ lastActivityAt: { isNull: true }, id: { lt: cursor.id } }],
    cursorOf: (row) => ({
      order: "recentActivity",
      sortAt: row.lastActivityAt,
      id: row.id,
    }),
  },
  // Oldest unanswered contact message first. Only defined for unreplied rows,
  // whose `contactRepliedAt` is never null.
  waitingLongest: {
    orderBy: (table, { asc }) => [asc(table.contactRepliedAt), asc(table.id)],
    cursorWhere: (cursor) =>
      cursor.sortAt
        ? [
            { contactRepliedAt: { gt: cursor.sortAt } },
            {
              contactRepliedAt: { eq: cursor.sortAt },
              id: { gt: cursor.id },
            },
          ]
        : [matchesNothing],
    cursorOf: (row) => ({
      order: "waitingLongest",
      sortAt: row.contactRepliedAt,
      id: row.id,
    }),
  },
}

const isQueryWhere = (value: unknown): value is QueryWhere =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const hasWhereParts = (where: QueryWhere): boolean =>
  Object.keys(where).length > 0

const getAndParts = (where: QueryWhere): QueryWhere[] => {
  if (Object.keys(where).length === 1 && Array.isArray(where.AND)) {
    return where.AND.filter(isQueryWhere)
  }

  return [where]
}

const addContactWhere = (where: QueryWhere, contactWhere: QueryWhere): void => {
  if (!hasWhereParts(contactWhere)) {
    return
  }

  const currentContactWhere = isQueryWhere(where.contact)
    ? where.contact
    : undefined
  if (!(currentContactWhere && hasWhereParts(currentContactWhere))) {
    where.contact = contactWhere
    return
  }

  where.contact = {
    AND: [...getAndParts(currentContactWhere), ...getAndParts(contactWhere)],
  }
}

const appendAndWhere = (where: QueryWhere, ...clauses: QueryWhere[]): void => {
  where.AND = [...(Array.isArray(where.AND) ? where.AND : []), ...clauses]
}

const BLOCKED_FILTER_FIELD = "blocked"

/**
 * The inbox hides blocked contacts unless the "Blocked" status is selected. A
 * contact filter that names the `blocked` field is the user stating what they
 * want, so the hidden default steps aside and the filter is read literally,
 * exactly as the Contacts page reads it — for `and` and `or` alike. AND-ing
 * the default on top would yield `blockedAt IS NULL AND blockedAt IS NOT NULL`
 * for "Blocked is true", which matches nothing.
 */
const contactFilterMentionsBlocked = (
  contactFilter: ContactFilterCriteriaInput | undefined,
): boolean =>
  contactFilter?.conditions.some(
    (condition) =>
      isQueryWhere(condition) && condition.field === BLOCKED_FILTER_FIELD,
  ) ?? false

/**
 * Response-SLA statuses read the window snapshot on the conversation row (set
 * only while an SLA window is open), so a row without one never matches and no
 * policy lookup is needed here. Breached = past the deadline; breaching = past
 * the working-time breaching instant but not yet overdue.
 */
const buildSlaWhere = (tags: readonly ConversationStatus[]): QueryWhere[] => {
  const now = new Date()
  return [
    ...(tags.includes("slaBreached") ? [{ responseDueAt: { lte: now } }] : []),
    ...(tags.includes("slaBreaching")
      ? [
          { responseSlaBreachingAt: { lte: now } },
          { responseDueAt: { gt: now } },
        ]
      : []),
  ]
}

const unique = <T>(values: readonly T[]): T[] => Array.from(new Set(values))

/** The conversation columns the raw predicates correlate on. */
type ConversationColumns = {
  id: AnyColumn
  workspaceId: AnyColumn
  contactId: AnyColumn
  sourceId: AnyColumn
  agentLastReadAt: AnyColumn
  contactRepliedAt: AnyColumn
  firstCustomerMessageAt: AnyColumn
  botEnabled: AnyColumn
  botResumeAt: AnyColumn
  botPauseReason: AnyColumn
}

const rawWhere = (
  build: (table: ConversationColumns) => SQL | undefined,
): QueryWhere => ({
  RAW: (table: ConversationColumns): SQL => build(table) ?? sql`TRUE`,
})

/**
 * One filter's contribution to the query: the `AND` clauses its request fields
 * produce, none when its fields are absent. The list runs in order and the
 * member scope is appended after all of them.
 */
type InboxListPredicate = (
  filters: InboxListFilters,
  workspaceId: string,
) => QueryWhere[]

// The helpers are called, not referenced: this module must not read `queries`
// exports at load time, because test suites across the monorepo mock that
// module with a partial factory.
const kindSql: Record<InboxListKind, (sourceId: AnyColumn) => SQL> = {
  direct: (sourceId) => isDirectConversationSql(sourceId),
  comment: (sourceId) => isCommentConversationSql(sourceId),
  review: (sourceId) => isReviewConversationSql(sourceId),
}

/**
 * The kind a filter implies when the request names none (the one rule is
 * `impliedInboxKinds`; the request is validated, so it holds at most one).
 * `sources` carries the ad, web page and private-reply filters, and `posts`
 * is empty in the private-reply mode.
 */
const impliedKind = ({
  posts,
  excludePosts,
  ...filters
}: InboxListFilters): InboxListKind | undefined =>
  impliedInboxKinds({
    ...filters,
    postIds: posts,
    excludePostIds: excludePosts,
  })
    .values()
    .next().value

const kindPredicate: InboxListPredicate = (filters) => {
  const effectiveKind = filters.kind ?? impliedKind(filters)
  return effectiveKind
    ? [rawWhere((t) => kindSql[effectiveKind](t.sourceId))]
    : []
}

/**
 * The thread's review, read by the id in its source (`reviewIdOfConversationSourceSql`
 * is NULL for any other source, so a non-review row never matches) and bounded
 * to the workspace. `unknown` matches a review whose recommendation was never
 * received.
 */
const recommendationPredicate: InboxListPredicate = (
  { recommendation },
  workspaceId,
) =>
  recommendation === undefined
    ? []
    : [
        rawWhere(
          (t) =>
            sql`EXISTS (SELECT 1 FROM ${reviewModel} WHERE ${reviewModel.id} = ${reviewIdOfConversationSourceSql(t.sourceId)} AND ${reviewModel.workspaceId} = ${workspaceId} AND ${
              recommendation === "unknown"
                ? sql`${reviewModel.recommendation} IS NULL`
                : sql`${reviewModel.recommendation} = ${recommendation}`
            })`,
        ),
      ]

const replyStatePredicate: InboxListPredicate = ({ replyState, tags }) => {
  // `noAdminReply` is the legacy spelling of `replyState=unreplied`.
  const state =
    replyState ?? (tags?.includes("noAdminReply") ? "unreplied" : undefined)
  if (!state) {
    return []
  }
  return state === "readNoReply"
    ? [
        conversationUnrepliedWhere,
        rawWhere((t) => sql`${t.agentLastReadAt} >= ${t.contactRepliedAt}`),
      ]
    : [conversationUnrepliedWhere]
}

/** `ContactToTag` rows of the conversation's contact (primary key `contactId, tagId`). */
const contactTagsSql = (t: ConversationColumns, tagIds?: string[]): SQL =>
  tagIds
    ? sql`SELECT 1 FROM ${contactsToTagsModel} WHERE ${contactsToTagsModel.contactId} = ${t.contactId} AND ${inArray(contactsToTagsModel.tagId, tagIds)}`
    : sql`SELECT 1 FROM ${contactsToTagsModel} WHERE ${contactsToTagsModel.contactId} = ${t.contactId}`

const tagPredicate: InboxListPredicate = ({
  tagIds,
  tagMatch,
  excludeTagIds,
  untagged,
}) => {
  const include = unique(tagIds ?? [])
  const exclude = unique(excludeTagIds ?? [])
  const clauses: QueryWhere[] = []
  if (include.length > 0) {
    // "all" counts the distinct matching tags against the requested count;
    // "any" (and a single tag) only needs one row.
    clauses.push(
      tagMatch === "any" || include.length === 1
        ? rawWhere((t) => sql`EXISTS (${contactTagsSql(t, include)})`)
        : rawWhere(
            (t) =>
              sql`(SELECT count(DISTINCT ${contactsToTagsModel.tagId}) FROM ${contactsToTagsModel} WHERE ${contactsToTagsModel.contactId} = ${t.contactId} AND ${inArray(contactsToTagsModel.tagId, include)}) = ${include.length}`,
          ),
    )
  }
  if (exclude.length > 0) {
    clauses.push(
      rawWhere((t) => sql`NOT EXISTS (${contactTagsSql(t, exclude)})`),
    )
  }
  if (untagged) {
    clauses.push(rawWhere((t) => sql`NOT EXISTS (${contactTagsSql(t)})`))
  }
  return clauses
}

/** Assigned to one of these users or teams, or (when asked) to nobody. */
const assigneesPredicate: InboxListPredicate = ({ assignees }) => {
  if (!assignees) {
    return []
  }
  const branches: QueryWhere[] = [
    ...(assignees.userIds.length > 0
      ? [{ assignedUserId: { in: unique(assignees.userIds) } }]
      : []),
    ...(assignees.inboxTeamIds.length > 0
      ? [{ assignedInboxTeamId: { in: unique(assignees.inboxTeamIds) } }]
      : []),
    ...(assignees.hasUnassigned
      ? [
          {
            assignedUserId: { isNull: true },
            assignedInboxTeamId: { isNull: true },
          },
        ]
      : []),
  ]
  return branches.length > 0 ? [{ OR: branches }] : []
}

/** Orders linked to the conversation, bounded to its workspace (`Order_conversationId_idx`). */
const linkedOrdersSql = (
  t: ConversationColumns,
  statuses?: OrderStatus[],
): SQL =>
  statuses
    ? sql`SELECT 1 FROM ${orderModel} WHERE ${orderModel.workspaceId} = ${t.workspaceId} AND ${orderModel.conversationId} = ${t.id} AND ${inArray(orderModel.status, statuses)}`
    : sql`SELECT 1 FROM ${orderModel} WHERE ${orderModel.workspaceId} = ${t.workspaceId} AND ${orderModel.conversationId} = ${t.id}`

const orderPredicate: InboxListPredicate = ({
  hasOrder,
  orderStatuses,
  excludeOrderStatuses,
}) => {
  const include = unique(orderStatuses ?? [])
  const exclude = unique(excludeOrderStatuses ?? [])
  const clauses: QueryWhere[] = []
  if (include.length > 0) {
    clauses.push(rawWhere((t) => sql`EXISTS (${linkedOrdersSql(t, include)})`))
  } else if (hasOrder !== undefined) {
    clauses.push(
      rawWhere((t) =>
        hasOrder
          ? sql`EXISTS (${linkedOrdersSql(t)})`
          : sql`NOT EXISTS (${linkedOrdersSql(t)})`,
      ),
    )
  }
  // Alone, this still matches conversations that have no order at all.
  if (exclude.length > 0) {
    clauses.push(
      rawWhere((t) => sql`NOT EXISTS (${linkedOrdersSql(t, exclude)})`),
    )
  }
  return clauses
}

const anyPostThread = (posts: PostThreadKey[], t: ConversationColumns) =>
  or(...posts.map((post) => postThreadMatchesSql(post, t)))

const postPredicate: InboxListPredicate = ({ posts, excludePosts }) => {
  const clauses: QueryWhere[] = []
  if (posts && posts.length > 0) {
    clauses.push(
      rawWhere((t) =>
        and(
          // Redundant with the match below; lets the planner use the
          // `(workspaceId, sourceId)` index before checking the inbox.
          inArray(t.sourceId, unique(posts.map((post) => post.externalPostId))),
          anyPostThread(posts, t),
        ),
      ),
    )
  }
  if (excludePosts && excludePosts.length > 0) {
    // Safe without a null guard: the kind predicate already limits the list to
    // comment threads, whose `sourceId` is never null.
    clauses.push(rawWhere((t) => sql`NOT ${anyPostThread(excludePosts, t)}`))
  }
  return clauses
}

/**
 * One source filter as SQL on the conversation's contact, from the activity
 * store: `any` is one `EXISTS` per activity type (pages and parameters share
 * one), `all` one per reference. No clause matches nothing.
 */
const sourceFilterSql = (
  { match, clauses }: InboxSourceFilter,
  workspaceId: string,
  t: ConversationColumns,
): SQL =>
  buildContactActivityExistsSql({
    workspaceId,
    contactId: t.contactId,
    clauses: clauses.map(({ field, references }) => ({
      config: CONTACT_ACTIVITY_FILTERS[field],
      references,
    })),
    match,
  })

/**
 * Source filters match the contact's direct chat only: the contact has zero or
 * one conversation with `sourceId IS NULL` (`Conversation_contactId_dm_key`),
 * and its comment and email threads are different conversations of the same
 * contact that the activity must not select.
 */
const sourcePredicate: InboxListPredicate = ({ sources }, workspaceId) =>
  sources && sources.length > 0
    ? [
        rawWhere((t) => sql`${t.sourceId} IS NULL`),
        ...sources.map((source) =>
          rawWhere((t) => sourceFilterSql(source, workspaceId, t)),
        ),
      ]
    : []

/**
 * `sent` = a private reply was recorded; `notSent` = none was. There is no
 * tracking cutoff: a comment conversation from before the marker existed
 * counts as `notSent`, which is harmless because Meta allows one private reply
 * per comment, within 7 days of it.
 */
const privateReplyPredicate: InboxListPredicate = ({ privateReplyStatus }) =>
  privateReplyStatus === undefined
    ? []
    : [
        {
          privateReplyAt:
            privateReplyStatus === "sent"
              ? { isNotNull: true }
              : { isNull: true },
        },
      ]

/** An unknown (NULL) live state matches neither value. */
const postLiveStatePredicate: InboxListPredicate = ({ postLiveState }) =>
  postLiveState === undefined ? [] : [{ sourcePostLiveState: postLiveState }]

const orderMarkedPredicate: InboxListPredicate = ({ orderMarked }) =>
  orderMarked === undefined
    ? []
    : [{ orderMarkedAt: orderMarked ? { isNotNull: true } : { isNull: true } }]

/**
 * The rule is `botStateSql` (shared with the contact filter `botState`): a pause
 * whose `botResumeAt` has passed counts as `handling`. Built inside the arrow so
 * no `queries` export is read at load time.
 */
const aiStatePredicate: InboxListPredicate = ({ aiState }) =>
  aiState === undefined ? [] : [rawWhere((t) => botStateSql(aiState, t))]

/**
 * One entry per `providerAiState`, over the contact inbox `ci` (the same shape
 * as `resolveThreadControlState`, via `isThreadControlActiveSql`). `handling` is
 * conservative: unexpired standby held by the AI role, with the role named by
 * Meta or by us (never an inferred or provenance-less label). `turnedOff` and
 * `handedOver` read the exit reason stored with the unexpired owned thread.
 */
const providerAiStateSql: Record<
  InboxProviderAiState,
  (ci: typeof contactInboxModel) => SQL
> = {
  handling: (ci) =>
    sql`${ci.threadControlState} = 'standby' AND ${isThreadControlActiveSql(ci)} AND ${ci.threadOwnerRole} = ${threadControlRoles.enum.ai_agent} AND ${ci.threadOwnerRoleSource} IN ('metaEvent', 'ourAction') AND ${isOwnerEvidenceFreshSql(ci)}`,
  turnedOff: (ci) =>
    sql`${ci.threadControlState} = 'owned' AND ${isThreadControlActiveSql(ci)} AND ${ci.threadAiExitReason} = 'turnedOff'`,
  handedOver: (ci) =>
    sql`${ci.threadControlState} = 'owned' AND ${isThreadControlActiveSql(ci)} AND ${ci.threadAiExitReason} = 'handedOver'`,
}

/**
 * The canonical DM (email threads share a contact with it but never carry
 * routing) of a contact with ANY routing-channel contact inbox in this workspace
 * in the asked state. The requested channel is tested inside the same EXISTS, so
 * one inbox must satisfy both. EXISTS keeps one row per conversation.
 */
const providerAiPredicate: InboxListPredicate = (
  { providerAiState, channel },
  workspaceId,
) => {
  if (providerAiState === undefined) {
    return []
  }
  const routingChannels = [...THREAD_CONTROL_CHANNELS]
  const channelFilter =
    channel && channel !== channelTypes.enum.omnichannel
      ? sql` AND ${contactInboxModel.channel} = ${channel}`
      : sql``
  return [
    rawWhere(
      (t) =>
        sql`${canonicalDmFirstRankSql(t.sourceId)} = 0 AND EXISTS (SELECT 1 FROM ${contactInboxModel} INNER JOIN ${inboxModel} ON ${inboxModel.id} = ${contactInboxModel.inboxId} WHERE ${contactInboxModel.contactId} = ${t.contactId} AND ${inboxModel.workspaceId} = ${workspaceId} AND ${inArray(contactInboxModel.channel, routingChannels)}${channelFilter} AND ${providerAiStateSql[providerAiState](contactInboxModel)})`,
    ),
  ]
}

/**
 * `column` inside the range and, when asked, inside the hour window (the hour
 * is read in the zone `zoneOf` returns, a timezone name expression). The zoned hour is computed
 * once per column and tested against a half-open `int4range`, so the zone is
 * not resolved again for each bound.
 */
const inDateRangeSql = (
  column: AnyColumn,
  range: InboxDateRange,
  zoneOf: (timezone: string) => SQL,
): SQL => {
  const inRange = sql`${column} >= ${range.from.toISOString()}::timestamptz AND ${column} < ${range.to.toISOString()}::timestamptz`
  const { hours } = range
  return hours
    ? sql`${inRange} AND EXTRACT(HOUR FROM ${column} AT TIME ZONE ${zoneOf(hours.timezone)})::int <@ int4range(${hours.from}::int, ${hours.to}::int)`
    : inRange
}

/**
 * Candidate conversations of "updated": a deduplicated UNION of three scans,
 * each on its own index: the conversation's last activity
 * (`Conversation_workspaceId_lastActivityAt_id_idx`), its last archive /
 * assignment change (`Conversation_workspaceId_inboxStateChangedAt_idx`) and
 * its contact's last tag change joined back to the contact's conversations
 * (`Contact_workspaceId_tagsChangedAt_id_idx`, `Conversation_contactId_idx`).
 * Uncorrelated, so the planner builds it once. Each branch tests its own
 * timestamp against the range and the hour window, so a row matches when one
 * of its three dates is inside both. With an hour window the timezone is
 * resolved once, in a leading CTE the three branches read.
 */
const updatedCandidatesSql = (
  range: InboxDateRange,
  workspaceId: string,
): SQL => {
  const sharedZone = () => sql`(SELECT name FROM inbox_zone)`
  const withZone = range.hours
    ? sql`WITH inbox_zone AS MATERIALIZED (SELECT ${resolvedTimezone(range.hours.timezone)} AS name) `
    : sql``
  return sql`${withZone}SELECT ${conversationModel.id} FROM ${conversationModel}
    WHERE ${conversationModel.workspaceId} = ${workspaceId}
      AND ${inDateRangeSql(conversationModel.lastActivityAt, range, sharedZone)}
  UNION
  SELECT ${conversationModel.id} FROM ${conversationModel}
    WHERE ${conversationModel.workspaceId} = ${workspaceId}
      AND ${inDateRangeSql(conversationModel.inboxStateChangedAt, range, sharedZone)}
  UNION
  SELECT ${conversationModel.id} FROM ${contactModel}
    INNER JOIN ${conversationModel} ON ${conversationModel.contactId} = ${contactModel.id}
    WHERE ${contactModel.workspaceId} = ${workspaceId}
      AND ${conversationModel.workspaceId} = ${workspaceId}
      AND ${inDateRangeSql(contactModel.tagsChangedAt, range, sharedZone)}`
}

/** One entry per date field. A NULL date never matches a range. */
const DATE_FIELD_WHERE: Record<
  InboxDateField,
  (range: InboxDateRange, workspaceId: string) => QueryWhere
> = {
  created: (range) =>
    rawWhere((t) =>
      inDateRangeSql(t.firstCustomerMessageAt, range, resolvedTimezone),
    ),
  updated: (range, workspaceId) =>
    rawWhere(
      (t) => sql`${t.id} IN (${updatedCandidatesSql(range, workspaceId)})`,
    ),
}

const dateRangePredicate: InboxListPredicate = ({ dateRange }, workspaceId) =>
  dateRange ? [DATE_FIELD_WHERE[dateRange.field](dateRange, workspaceId)] : []

/** Outcome, priority and Needs Attention: the conversation's latest analysis, in SQL. */
const intelligencePredicate: InboxListPredicate = (filters, workspaceId) =>
  hasIntelligenceFilters(filters)
    ? [rawWhere((t) => intelligenceSnapshotSql(workspaceId, t.id, filters))]
    : []

const INBOX_LIST_PREDICATES: readonly InboxListPredicate[] = [
  kindPredicate,
  replyStatePredicate,
  tagPredicate,
  assigneesPredicate,
  orderPredicate,
  postPredicate,
  sourcePredicate,
  privateReplyPredicate,
  postLiveStatePredicate,
  orderMarkedPredicate,
  aiStatePredicate,
  providerAiPredicate,
  recommendationPredicate,
  dateRangePredicate,
  intelligencePredicate,
]

/** Archive state: an explicit `resolution`, else the legacy `archived` tag, else open. */
const resolveResolution = (filters: InboxListFilters): InboxResolution =>
  filters.resolution ?? (filters.tags?.includes("archived") ? "closed" : "open")

const archivedWhere: Record<InboxResolution, QueryWhere | undefined> = {
  open: { archivedAt: { isNull: true } },
  closed: { archivedAt: { isNotNull: true } },
  all: undefined,
}

/** The assignee `where` columns for the legacy single `assignedId` value. */
const buildAssigneeWhere = (assignedId: string): QueryWhere => {
  if (assignedId === UNASSIGNED_ASSIGNEE_VALUE) {
    return {
      assignedUserId: { isNull: true },
      assignedInboxTeamId: { isNull: true },
    }
  }
  const selection = parseConversationAssigneeValues([assignedId])
  if (selection.userIds[0]) {
    return { assignedUserId: selection.userIds[0] }
  }
  if (selection.inboxTeamIds[0]) {
    return { assignedInboxTeamId: selection.inboxTeamIds[0] }
  }
  return {}
}

/**
 * Pure where-builder for the inbox conversation list: the request filters, the
 * keyset cursor and the caller's scope. No cache, no I/O.
 */
export function buildInboxListWhere(
  workspaceId: string,
  filters: InboxListFilters,
  cursor: InboxListCursor | null,
  access: InboxListAccess,
): QueryWhere {
  const tags = filters.tags ?? []
  const where: QueryWhere = { workspaceId }

  const archived = archivedWhere[resolveResolution(filters)]
  if (archived) {
    Object.assign(where, archived)
  }

  // `blocked` is never pruned by the email/phone scope, so the raw request
  // filter is the right thing to inspect here.
  if (
    !(
      tags.includes("blocked") ||
      contactFilterMentionsBlocked(filters.contactFilter)
    )
  ) {
    where.contact = { blockedAt: { isNull: true } }
  }

  if (cursor) {
    where.OR = inboxListOrderStrategies[cursor.order].cursorWhere(cursor)
  }

  if (filters.botCategory === "bot") {
    where.botEnabled = true
  } else if (filters.botCategory === "human") {
    where.botEnabled = false
  }

  // Explicit boolean wins over the category.
  if (filters.botEnabled !== null && filters.botEnabled !== undefined) {
    where.botEnabled = filters.botEnabled
  }

  if (filters.assignedId !== null && filters.assignedId !== undefined) {
    Object.assign(where, buildAssigneeWhere(filters.assignedId))
  }

  // "omnichannel" is a UI-only sentinel meaning "no channel restriction" —
  // it is never a real value stored on contactInboxes.channel.
  // Channel and inboxes test one contact inbox together, so a channel with
  // inboxes of another channel matches nothing rather than either alone.
  const hasChannel =
    filters.channel !== undefined &&
    filters.channel !== channelTypes.enum.omnichannel
  if (hasChannel || filters.inboxIds) {
    where.contactInboxes = {
      ...(hasChannel ? { channel: filters.channel } : {}),
      ...(filters.inboxIds ? { inboxId: { in: filters.inboxIds } } : {}),
    }
  }

  if (filters.keyword) {
    addContactWhere(
      where,
      buildSmartKeywordWhere(filters.keyword, {
        workspaceId,
        includeEmailAndPhone: access.includeEmailAndPhone,
      }),
    )
  }

  if (tags.includes("unread")) {
    appendAndWhere(where, conversationUnreadWhere)
  }
  if (tags.includes("followUp")) {
    where.followed = true
  }
  if (tags.includes("blocked")) {
    addContactWhere(where, { blockedAt: { isNotNull: true } })
  }
  const slaWhere = buildSlaWhere(tags)
  if (slaWhere.length > 0) {
    appendAndWhere(where, ...slaWhere)
  }

  const predicateClauses = INBOX_LIST_PREDICATES.flatMap((predicate) =>
    predicate(filters, workspaceId),
  )
  if (predicateClauses.length > 0) {
    appendAndWhere(where, ...predicateClauses)
  }

  // Phone / email presence is email-and-phone information: callers who may
  // not see them get the list as if neither shortcut was sent, true or false.
  // Each is AND-ed onto the contact relation on its own, never inside the
  // advanced contact filter's OR group.
  if (access.includeEmailAndPhone) {
    for (const [infoType, present] of [
      ["phone", filters.hasPhone],
      ["email", filters.hasEmail],
    ] as const) {
      if (present !== undefined) {
        addContactWhere(where, buildContactInfoPresenceWhere(infoType, present))
      }
    }
  }

  const contactFilter = pruneEmailPhoneFilterConditions(
    filters.contactFilter,
    access.includeEmailAndPhone,
  )
  if (contactFilter) {
    addContactWhere(where, applyContactFilter(contactFilter, workspaceId))
  }

  if (access.scopeWhere) {
    appendAndWhere(where, access.scopeWhere)
  }

  return where
}

/**
 * The list `where` (filters, member scope, no cursor) narrowed to these
 * conversations: the rows among `conversationIds` that the list would show.
 * It is the very predicate of the list, so a row is a member exactly when the
 * list would return it. An empty id list matches nothing.
 */
export function buildInboxMembershipWhere(
  workspaceId: string,
  filters: InboxListFilters,
  access: InboxListAccess,
  conversationIds: readonly string[],
): QueryWhere {
  const ids = unique(conversationIds).slice(0, INBOX_MEMBERSHIP_MAX_IDS)
  if (ids.length === 0) {
    return matchesNothing
  }
  const where = buildInboxListWhere(workspaceId, filters, null, access)
  appendAndWhere(where, { id: { in: ids } })
  return where
}
