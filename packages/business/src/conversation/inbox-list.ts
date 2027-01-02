import {
  INBOX_MEMBERSHIP_MAX_IDS,
  type InboxDateField,
  type IntelligenceOutput,
} from "@chatbotx.io/database/partials"
import { parseConversationAssigneeValues } from "@chatbotx.io/database/queries"
import {
  buildInboxListWhere,
  buildInboxMembershipWhere,
  channelPostRepository,
  type InboxListAccess,
  type InboxListCursor,
  type InboxListFilters,
  inboxListOrderStrategies,
  intelligenceSnapshotRepository,
} from "@chatbotx.io/database/repositories"
import { contactActivityTextReferenceRepository } from "@chatbotx.io/database/repositories/contact-activity"
import { isStaleAnalysis } from "../conversation-intelligence/policy"
import { conversationIntelligenceService } from "../conversation-intelligence/service"
import { inboxTeamService } from "../enterprise/inbox-team/service"
import { validationException } from "../errors"
import { inboxService } from "../inbox/service"
import { tagService } from "../tag/service"
import { workspaceMemberService } from "../workspace-member/service"
import {
  buildSourceFilters,
  type InboxSourceRequest,
  websiteSourceValues,
} from "./inbox-source-filters"
import {
  type ConversationWithConfig,
  type ConversationWithRelations,
  conversationService,
} from "./service"

/**
 * The inbox list as a caller asks for it: the repository filters, except that
 * posts and assignees arrive as the ids the public API exposes, and the date
 * range arrives as the flat request fields. Ids are resolved in the workspace
 * here before they reach a query.
 */
export type InboxListRequestFilters = Omit<
  InboxListFilters,
  "assignees" | "posts" | "excludePosts" | "dateRange" | "sources"
> &
  InboxSourceRequest & {
    /** `u_<id>`, `t_<id>` or `unassigned`. */
    assignedIds?: string[]
    excludePostIds?: string[]
    /** `dateField`, `from` and `to` come together; the hour window needs both hours and `timezone`. */
    dateField?: InboxDateField
    from?: Date
    to?: Date
    hourFrom?: number
    hourTo?: number
    timezone?: string
  }

const toDateRange = ({
  dateField,
  from,
  to,
  hourFrom,
  hourTo,
  timezone,
}: InboxListRequestFilters): InboxListFilters["dateRange"] => {
  if (!(dateField && from && to)) {
    return
  }
  const hasHours =
    hourFrom !== undefined && hourTo !== undefined && timezone !== undefined
  return {
    field: dateField,
    from,
    to,
    hours: hasHours ? { from: hourFrom, to: hourTo, timezone } : undefined,
  }
}

const unique = <T>(values: readonly T[]): T[] => Array.from(new Set(values))

/** 422 whose message names `field` (the API forwards only the message) and the ids of it that do not exist in the caller's workspace. */
const assertAllResolved = (
  field: string,
  label: string,
  requested: readonly string[],
  found: ReadonlySet<string>,
): void => {
  const missing = unique(requested).filter((id) => !found.has(id))
  if (missing.length > 0) {
    throw validationException(
      field,
      `${field}: unknown ${label} in this workspace: ${missing.join(", ")}`,
    )
  }
}

/**
 * Looks every referenced id up once per kind (batched, workspace-scoped) and
 * returns the repository filters. An id that is not in the workspace is a 422
 * on its own field, whichever workspace it belongs to.
 */
const resolveFilters = async (
  workspaceId: string,
  request: InboxListRequestFilters,
) => {
  const {
    assignedIds,
    postIds,
    excludePostIds,
    dateField: _dateField,
    from: _from,
    to: _to,
    hourFrom: _hourFrom,
    hourTo: _hourTo,
    timezone: _timezone,
    ...filters
  } = request
  const resolvedFilters: InboxListFilters = filters
  const assignees = assignedIds
    ? parseConversationAssigneeValues(assignedIds)
    : undefined
  const tagIds = unique([
    ...(filters.tagIds ?? []),
    ...(filters.excludeTagIds ?? []),
  ])
  const requestedPostIds = unique([
    ...(postIds ?? []),
    ...(excludePostIds ?? []),
  ])

  const websiteValues = websiteSourceValues(request)

  const [tags, posts, members, teams, websiteDictionary, inboxes] =
    await Promise.all([
      tagIds.length > 0
        ? tagService.findManyByIds({ workspaceId, ids: tagIds })
        : [],
      requestedPostIds.length > 0
        ? channelPostRepository.findByIds({
            ids: requestedPostIds,
            workspaceId,
          })
        : [],
      assignees && assignees.userIds.length > 0
        ? workspaceMemberService.listExistingUserIds({
            workspaceId,
            userIds: assignees.userIds,
          })
        : [],
      assignees && assignees.inboxTeamIds.length > 0
        ? inboxTeamService.listExistingIds({
            workspaceId,
            ids: assignees.inboxTeamIds,
          })
        : [],
      // Read only: a value the dictionary does not hold was never recorded.
      websiteValues.length > 0
        ? contactActivityTextReferenceRepository.findByValues({
            values: websiteValues,
            workspaceId,
          })
        : [],
      filters.inboxIds
        ? inboxService.listLabelsByIds({ workspaceId, ids: filters.inboxIds })
        : [],
    ])

  assertAllResolved(
    "inboxIds",
    "inbox ids",
    filters.inboxIds ?? [],
    new Set(inboxes.map((inbox) => inbox.id)),
  )
  const tagById = new Set(tags.map((tag) => tag.id))
  assertAllResolved("tagIds", "tag ids", filters.tagIds ?? [], tagById)
  assertAllResolved(
    "excludeTagIds",
    "tag ids",
    filters.excludeTagIds ?? [],
    tagById,
  )
  const postById = new Map(posts.map((post) => [post.id, post]))
  const postIdSet = new Set(postById.keys())
  assertAllResolved("postIds", "post ids", postIds ?? [], postIdSet)
  assertAllResolved(
    "excludePostIds",
    "post ids",
    excludePostIds ?? [],
    postIdSet,
  )
  if (assignees) {
    assertAllResolved(
      "assignedIds",
      "assignee ids",
      assignees.userIds,
      new Set(members.map((member) => member.userId)),
    )
    assertAllResolved(
      "assignedIds",
      "assignee ids",
      assignees.inboxTeamIds,
      new Set(teams.map((team) => team.id)),
    )
  }

  const toThreadKeys = (ids: string[] | undefined) =>
    unique(ids ?? []).flatMap((id) => {
      const post = postById.get(id)
      return post
        ? [{ externalPostId: post.externalPostId, inboxId: post.inboxId }]
        : []
    })

  const resolved: InboxListFilters = {
    ...resolvedFilters,
    assignees,
    // The private-reply mode reads the activity store (`sources`), not threads.
    posts:
      filters.postSourceMode === "privateReplyDm" ? [] : toThreadKeys(postIds),
    excludePosts: toThreadKeys(excludePostIds),
    sources: buildSourceFilters(request, websiteDictionary),
    dateRange: toDateRange(request),
  }
  // Outcome, priority and Needs Attention filter in SQL (`buildInboxListWhere`).
  return { filters: resolved }
}

/**
 * One keyset page of the inbox list. Reads `limit + 1` rows to learn whether
 * another page exists; `nextCursor` is the position after the last returned
 * row, or `null` on the last page; `firstCursor` is where the page starts. The caller's scope arrives as plain data
 * (`access`), so the public and private lists share this one entry point.
 */
export const listInboxPage = async <W extends ConversationWithConfig>(props: {
  workspaceId: string
  filters: InboxListRequestFilters
  cursor: InboxListCursor | null
  access: InboxListAccess
  limit: number
  with: W
}): Promise<{
  rows: (ConversationWithRelations<W> & {
    intelligence?:
      | (Pick<IntelligenceOutput, "outcome" | "priority"> & { stale: boolean })
      | null
  })[]
  nextCursor: InboxListCursor | null
  /** The position of the page's first row, or `null` for an empty page. */
  firstCursor: InboxListCursor | null
}> => {
  const { limit, workspaceId } = props
  const { filters } = await resolveFilters(workspaceId, props.filters)
  const strategy = inboxListOrderStrategies[filters.order ?? "recentActivity"]
  const fetched = await conversationService.findManyQuery({
    where: buildInboxListWhere(
      workspaceId,
      filters,
      props.cursor,
      props.access,
    ),
    orderBy: strategy.orderBy,
    limit: limit + 1,
    with: props.with,
  })
  const hasMore = fetched.length > limit
  const rows = hasMore ? fetched.slice(0, limit) : fetched
  const snapshots = new Map<
    string,
    Pick<IntelligenceOutput, "outcome" | "priority"> & { stale: boolean }
  >()
  // A workspace that never turned intelligence on has no snapshot to badge.
  if (
    rows.length &&
    (await conversationIntelligenceService.activation(workspaceId)).enabledAt
  ) {
    const latest = await intelligenceSnapshotRepository.latest(
      workspaceId,
      rows.map((row) => row.id),
    )
    const setting = latest.length
      ? await conversationIntelligenceService.getSettings(workspaceId)
      : null
    for (const { episode, analysis } of latest) {
      snapshots.set(episode.conversationId, {
        outcome: analysis.output.outcome,
        priority: analysis.output.priority,
        stale: isStaleAnalysis(analysis, episode, setting?.version),
      })
    }
  }
  const first = rows.at(0)
  const last = rows.at(-1)
  return {
    rows: rows.map((row) => ({
      ...row,
      intelligence: snapshots.get(row.id) ?? null,
    })),
    nextCursor: hasMore && last ? strategy.cursorOf(last) : null,
    firstCursor: first ? strategy.cursorOf(first) : null,
  }
}

/** What a membership read tells about a row: whether it is still listed, and where it sorts. */
export type InboxMembershipRow = {
  id: string
  lastActivityAt: Date | null
  contactRepliedAt: Date | null
}

/**
 * Which of `conversationIds` the inbox list would show for these filters and
 * this caller, with the two sort keys the list orders by. One bounded read (no
 * relations, at most `INBOX_MEMBERSHIP_MAX_IDS` ids) that the builder runs to
 * keep an open list in step with realtime events; ids of another workspace or
 * outside the caller's scope never match.
 */
export const listInboxMembership = async (props: {
  workspaceId: string
  filters: InboxListRequestFilters
  access: InboxListAccess
  conversationIds: readonly string[]
}): Promise<InboxMembershipRow[]> => {
  const { filters } = await resolveFilters(props.workspaceId, props.filters)
  return await conversationService.findSortKeysQuery({
    where: buildInboxMembershipWhere(
      props.workspaceId,
      filters,
      props.access,
      props.conversationIds,
    ),
    limit: INBOX_MEMBERSHIP_MAX_IDS,
  })
}
