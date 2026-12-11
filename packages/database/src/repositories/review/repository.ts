import {
  REVIEW_CONVERSATION_SOURCE_PREFIX,
  reviewConversationSourceId,
  reviewIdOfConversationSource,
} from "@chatbotx.io/utils/conversation"
import {
  and,
  type DatabaseClient,
  db,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  type SQL,
  sql,
} from "../../client"
import type {
  ReviewProvider,
  ReviewRecommendationFilter,
} from "../../partials/review"
import {
  contactInboxModel,
  conversationModel,
  inboxModel,
  reviewModel,
} from "../../schema"

export type ReviewRow = typeof reviewModel.$inferSelect

/** Which review a provider event is about. */
export type ReviewIdentity = {
  inboxId: string
  providerReviewKey: string
  workspaceId: string
}

export type ReviewEventAction = "add" | "edit"

/**
 * The columns an event carried. A key that is `undefined` was absent from the
 * event and keeps the stored value; only `text` may be an explicit `null`
 * (the provider sent `review_text: null`), which clears the column.
 * `providerCreatedAt` is read for an `add` only.
 */
export type ReviewEventFields = Partial<
  {
    [Key in
      | "providerCreatedAt"
      | "rating"
      | "recommendation"
      | "reviewerExternalId"
      | "reviewerName"]: NonNullable<ReviewRow[Key]>
  } & Pick<ReviewRow, "text">
>

export type UpsertReviewFromEventInput = ReviewIdentity & {
  action: ReviewEventAction
  fields: ReviewEventFields
  provider: ReviewProvider
}

export type EnsureReviewInput = ReviewIdentity & { provider: ReviewProvider }

const conflictTarget = [reviewModel.inboxId, reviewModel.providerReviewKey]

const findByKey = async (
  input: ReviewIdentity,
  tx: DatabaseClient = db,
): Promise<ReviewRow | null> => {
  const [row] = await tx
    .select()
    .from(reviewModel)
    .where(
      and(
        eq(reviewModel.workspaceId, input.workspaceId),
        eq(reviewModel.inboxId, input.inboxId),
        eq(reviewModel.providerReviewKey, input.providerReviewKey),
      ),
    )
    .limit(1)
  return row ?? null
}

/**
 * Applies a provider add / edit to the review, creating the row when it was
 * never seen. One statement; the unique key arbitrates concurrent events.
 *
 * Sparse: on conflict only the keys present in `fields` are written, an absent
 * key keeps its value, `text: null` clears the text. `providerCreatedAt` is
 * kept once set and is written by an `add` only. Last processed wins. A deleted
 * review is never changed (and a row of another workspace is never touched):
 * the statement returns `null`, which the caller treats as "deleted".
 */
const upsertFromEvent = async (
  input: UpsertReviewFromEventInput,
  tx: DatabaseClient = db,
): Promise<ReviewRow | null> => {
  const { fields } = input
  const providerCreatedAt =
    input.action === "add" ? fields.providerCreatedAt : undefined

  const [row] = await tx
    .insert(reviewModel)
    .values({
      inboxId: input.inboxId,
      provider: input.provider,
      providerCreatedAt: providerCreatedAt ?? null,
      providerReviewKey: input.providerReviewKey,
      rating: fields.rating ?? null,
      recommendation: fields.recommendation ?? null,
      reviewerExternalId: fields.reviewerExternalId ?? null,
      reviewerName: fields.reviewerName ?? null,
      text: fields.text ?? null,
      workspaceId: input.workspaceId,
    })
    .onConflictDoUpdate({
      set: {
        ...(fields.rating !== undefined && { rating: fields.rating }),
        ...(fields.recommendation !== undefined && {
          recommendation: fields.recommendation,
        }),
        ...(fields.reviewerExternalId !== undefined && {
          reviewerExternalId: fields.reviewerExternalId,
        }),
        ...(fields.reviewerName !== undefined && {
          reviewerName: fields.reviewerName,
        }),
        ...(fields.text !== undefined && { text: fields.text }),
        ...(providerCreatedAt !== undefined && {
          providerCreatedAt: sql`COALESCE(${reviewModel.providerCreatedAt}, excluded."providerCreatedAt")`,
        }),
        updatedAt: sql`now()`,
      },
      setWhere: and(
        isNull(reviewModel.deletedAt),
        eq(reviewModel.workspaceId, input.workspaceId),
      ),
      target: conflictTarget,
    })
    .returning()
  return row ?? null
}

/**
 * The review a comment needs when its review was never seen: creates an empty
 * row, or returns the existing one (deleted included). Concurrent callers get
 * the same row. Returns `null` when the key belongs to another workspace, or the
 * row vanished between the two statements (e.g. a purge).
 */
const ensureForComment = async (
  input: EnsureReviewInput,
  tx: DatabaseClient = db,
): Promise<ReviewRow | null> => {
  const [created] = await tx
    .insert(reviewModel)
    .values({
      inboxId: input.inboxId,
      provider: input.provider,
      providerReviewKey: input.providerReviewKey,
      workspaceId: input.workspaceId,
    })
    .onConflictDoNothing({ target: conflictTarget })
    .returning()
  return created ?? (await findByKey(input, tx))
}

/**
 * Marks the review deleted and clears its text; inserts it already deleted when
 * it was never seen, so a later add cannot revive it. `deletedAt` is set once.
 * Returns `null` only when the key belongs to another workspace.
 */
const markDeleted = async (
  input: EnsureReviewInput,
  tx: DatabaseClient = db,
): Promise<ReviewRow | null> => {
  const [row] = await tx
    .insert(reviewModel)
    .values({
      deletedAt: sql`now()`,
      inboxId: input.inboxId,
      provider: input.provider,
      providerReviewKey: input.providerReviewKey,
      workspaceId: input.workspaceId,
    })
    .onConflictDoUpdate({
      set: {
        deletedAt: sql`COALESCE(${reviewModel.deletedAt}, now())`,
        text: null,
        // A redelivered removal leaves the row exactly as it was.
        updatedAt: sql`CASE WHEN ${reviewModel.deletedAt} IS NULL THEN now() ELSE ${reviewModel.updatedAt} END`,
      },
      setWhere: eq(reviewModel.workspaceId, input.workspaceId),
      target: conflictTarget,
    })
    .returning()
  return row ?? null
}

export type ReviewListCursor = {
  /** `createdAt` to the microsecond, as `createdAtCursor` of the last row. */
  createdAt: string
  id: string
}

export type ReviewListInput = {
  workspaceId: string
  inboxIds?: string[]
  recommendation?: ReviewRecommendationFilter
  includeDeleted: boolean
  /** Inclusive, on `createdAt` (first seen). */
  from?: Date
  /** Exclusive, on `createdAt`. */
  to?: Date
  /** A condition on `Conversation` (`conversationMemberScope.sqlWhere`): a review is in scope when one of its conversations satisfies it. Absent = every review. */
  memberScope?: SQL
  cursor?: ReviewListCursor
  limit: number
}

export type ReviewWithInbox = ReviewRow & {
  inboxConnected: boolean
  /** `createdAt` as ISO text with microseconds: the keyset value of the next page. */
  createdAtCursor: string
}

/** The conversations of one review (`sourceId = 'review:<id>'`) among the ones the caller may see. */
export type ReviewThreadInfo = {
  conversationCount: number
  /** The contact inbox of the reviewer on the review's inbox, when one exists and the caller may see it. */
  reviewerContactId: string | null
  reviewerContactInboxId: string | null
  /** The reviewer's own review conversation. */
  reviewerConversationId: string | null
}

const reviewSourceIdSql = () =>
  sql`${REVIEW_CONVERSATION_SOURCE_PREFIX} || ${reviewModel.id}::text`

/**
 * The review has a conversation the member may see. The correlated lookup is on
 * `(workspaceId, sourceId)`, the leading columns of
 * `Conversation_workspaceId_sourceId_lastActivityAt_id_idx`; the integration
 * test `inbox-list-source-plan` asserts no sequential scan on `Conversation`.
 */
const hasConversationInScopeSql = (scope: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${conversationModel} WHERE ${conversationModel.workspaceId} = ${reviewModel.workspaceId} AND ${conversationModel.sourceId} = ${reviewSourceIdSql()} AND ${scope})`

const createdAtCursorSql = () =>
  sql<string>`to_char(${reviewModel.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

const reviewWithInboxColumns = () => ({
  review: reviewModel,
  inboxConnected: sql<boolean>`${inboxModel.status} = 'connected'`,
  createdAtCursor: createdAtCursorSql(),
})

const toReviewWithInbox = (row: {
  review: ReviewRow
  inboxConnected: boolean
  createdAtCursor: string
}): ReviewWithInbox => ({
  ...row.review,
  inboxConnected: row.inboxConnected,
  createdAtCursor: row.createdAtCursor,
})

const recommendationWhere = (
  recommendation: ReviewRecommendationFilter,
): SQL =>
  recommendation === "unknown"
    ? sql`${reviewModel.recommendation} IS NULL`
    : sql`${reviewModel.recommendation} = ${recommendation}`

/**
 * One review of the workspace with its inbox's state; `null` when it does not
 * exist, belongs to another workspace, or is outside the member's scope.
 */
const findWithInbox = async (
  input: { id: string; workspaceId: string; memberScope?: SQL },
  tx: DatabaseClient = db,
): Promise<ReviewWithInbox | null> => {
  const [row] = await tx
    .select(reviewWithInboxColumns())
    .from(reviewModel)
    .innerJoin(inboxModel, eq(inboxModel.id, reviewModel.inboxId))
    .where(
      and(
        eq(reviewModel.workspaceId, input.workspaceId),
        eq(reviewModel.id, input.id),
        input.memberScope && hasConversationInScopeSql(input.memberScope),
      ),
    )
    .limit(1)
  return row ? toReviewWithInbox(row) : null
}

/**
 * Reviews of the workspace by id, each with its inbox's state, in one
 * statement (a page of conversations asks for its reviews once).
 */
const findWithInboxByIds = async (
  input: { ids: readonly string[]; workspaceId: string },
  tx: DatabaseClient = db,
): Promise<ReviewWithInbox[]> => {
  if (input.ids.length === 0) {
    return []
  }
  const rows = await tx
    .select(reviewWithInboxColumns())
    .from(reviewModel)
    .innerJoin(inboxModel, eq(inboxModel.id, reviewModel.inboxId))
    .where(
      and(
        eq(reviewModel.workspaceId, input.workspaceId),
        inArray(reviewModel.id, [...input.ids]),
      ),
    )
  return rows.map(toReviewWithInbox)
}

/**
 * The workspace's reviews, newest first seen first (`createdAt DESC, id DESC`,
 * `NULLS LAST` on both so the order is exactly the one of
 * `Review_workspaceId_createdAt_id_idx`). Returns up to `limit` rows; the caller
 * asks for one more than it shows to know whether a next page exists.
 */
const list = async (
  input: ReviewListInput,
  tx: DatabaseClient = db,
): Promise<ReviewWithInbox[]> => {
  const rows = await tx
    .select(reviewWithInboxColumns())
    .from(reviewModel)
    .innerJoin(inboxModel, eq(inboxModel.id, reviewModel.inboxId))
    .where(
      and(
        eq(reviewModel.workspaceId, input.workspaceId),
        input.inboxIds && inArray(reviewModel.inboxId, input.inboxIds),
        input.recommendation && recommendationWhere(input.recommendation),
        input.includeDeleted ? undefined : isNull(reviewModel.deletedAt),
        input.from && gte(reviewModel.createdAt, input.from),
        input.to && lt(reviewModel.createdAt, input.to),
        input.memberScope && hasConversationInScopeSql(input.memberScope),
        input.cursor &&
          sql`(${reviewModel.createdAt}, ${reviewModel.id}) < (${input.cursor.createdAt}::timestamptz, ${input.cursor.id})`,
      ),
    )
    .orderBy(
      sql`${reviewModel.createdAt} DESC NULLS LAST, ${reviewModel.id} DESC NULLS LAST`,
    )
    .limit(input.limit)
  return rows.map(toReviewWithInbox)
}

/**
 * The conversations of a page of reviews, in two bounded statements (no query
 * per review): the exact number of conversations of each review the caller may
 * see, and the reviewer's own conversation (the contact inbox of
 * `(review.inboxId, reviewerExternalId)`, then its `review:<id>` conversation,
 * `Conversation_contactId_sourceId_key`). Without a member scope the reviewer's
 * contact is returned even when the reviewer has no conversation yet.
 */
const listThreadInfo = async (
  input: {
    workspaceId: string
    reviews: readonly Pick<ReviewRow, "id" | "inboxId" | "reviewerExternalId">[]
    memberScope?: SQL
  },
  tx: DatabaseClient = db,
): Promise<Map<string, ReviewThreadInfo>> => {
  const result = new Map<string, ReviewThreadInfo>()
  if (input.reviews.length === 0) {
    return result
  }
  for (const review of input.reviews) {
    result.set(review.id, {
      conversationCount: 0,
      reviewerContactId: null,
      reviewerContactInboxId: null,
      reviewerConversationId: null,
    })
  }
  const sourceIds = input.reviews.map((review) =>
    reviewConversationSourceId(review.id),
  )
  const counts = await tx
    .select({
      sourceId: conversationModel.sourceId,
      count: sql<number>`count(*)::int`,
    })
    .from(conversationModel)
    .where(
      and(
        eq(conversationModel.workspaceId, input.workspaceId),
        inArray(conversationModel.sourceId, sourceIds),
        input.memberScope,
      ),
    )
    .groupBy(conversationModel.sourceId)
  for (const { sourceId, count } of counts) {
    const id = reviewIdOfConversationSource(sourceId)
    const info = id ? result.get(id) : undefined
    if (info) {
      info.conversationCount = count
    }
  }

  const reviewers = input.reviews.filter(
    (review): review is typeof review & { reviewerExternalId: string } =>
      review.reviewerExternalId !== null,
  )
  if (reviewers.length === 0) {
    return result
  }
  const reviewerRows = await tx
    .select({
      reviewId: reviewModel.id,
      contactId: contactInboxModel.contactId,
      contactInboxId: contactInboxModel.id,
      conversationId: conversationModel.id,
    })
    .from(reviewModel)
    .innerJoin(
      contactInboxModel,
      and(
        eq(contactInboxModel.inboxId, reviewModel.inboxId),
        eq(contactInboxModel.sourceId, reviewModel.reviewerExternalId),
      ),
    )
    .leftJoin(
      conversationModel,
      and(
        eq(conversationModel.contactId, contactInboxModel.contactId),
        eq(conversationModel.workspaceId, reviewModel.workspaceId),
        sql`${conversationModel.sourceId} = ${reviewSourceIdSql()}`,
      ),
    )
    .where(
      and(
        eq(reviewModel.workspaceId, input.workspaceId),
        inArray(
          reviewModel.id,
          reviewers.map((review) => review.id),
        ),
        input.memberScope,
      ),
    )
  for (const row of reviewerRows) {
    const info = result.get(row.reviewId)
    if (info) {
      info.reviewerContactId = row.contactId
      info.reviewerContactInboxId = row.contactInboxId
      info.reviewerConversationId = row.conversationId
    }
  }
  return result
}

/**
 * The rows a reply to a review is sent through: the reviewer's conversation
 * and the contact inbox of the review's inbox, each scoped to the workspace.
 */
const findReplyRows = async (
  input: {
    workspaceId: string
    conversationId: string
    contactInboxId: string
  },
  tx: DatabaseClient = db,
) => {
  const [conversation, contactInbox] = await Promise.all([
    tx.query.conversationModel.findFirst({
      where: { id: input.conversationId, workspaceId: input.workspaceId },
    }),
    tx.query.contactInboxModel.findFirst({
      where: {
        id: input.contactInboxId,
        inbox: { workspaceId: input.workspaceId },
      },
    }),
  ])
  return { conversation, contactInbox }
}

export const reviewRepository = {
  ensureForComment,
  findByKey,
  findReplyRows,
  findWithInbox,
  findWithInboxByIds,
  list,
  listThreadInfo,
  markDeleted,
  upsertFromEvent,
}
