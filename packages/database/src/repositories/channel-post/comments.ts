import type { AnyPgColumn } from "drizzle-orm/pg-core"
import {
  type AnyColumn,
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  isNull,
  or,
  type SQL,
  sql,
} from "../../client"
import {
  contactInboxModel,
  contactModel,
  contactsToTagsModel,
  conversationModel,
  tagModel,
  userModel,
} from "../../schema"

/** One commenter's thread under a post: the conversation their comments sit in. */
export type PostCommentThread = {
  contactId: string
  id: string
  /** The external id of the post the thread belongs to. */
  postExternalId: string
}

/** A post as the thread lookup sees it: its external id and the inbox it was listed from. */
export type PostThreadKey = { externalPostId: string; inboxId: string }

/** How a contact reaches one inbox; a comment's `contactInboxId` names it. */
export type CommenterContactInbox = {
  contactId: string
  id: string
  inboxId: string
}

export type PostCommenter = {
  avatar: string | null
  /** For the export path only, behind the email-and-phone permission; never in a comment's output. */
  email: string | null
  id: string
  name: string | null
  phoneNumber: string | null
  tags: { id: string; name: string }[]
}

/**
 * Newest threads one read keeps, across all of its posts. A comment thread is
 * one conversation per commenter; the cap keeps the comment read's
 * `conversationId = ANY(…)` bounded for a very large post (or twenty merged
 * ones), and drops the least recently active commenters first.
 */
export const MAX_COMMENT_THREADS_PER_READ = 5000

/** One bigint-array parameter: the statement stays one bind however many ids there are. */
const unique = (values: string[]): string[] => Array.from(new Set(values))

const anyOf = (column: AnyPgColumn, ids: string[]) =>
  sql`${column} = ANY(${sql.param(ids)}::bigint[])`

/** The threads of one read, and whether a tag filter saw only the newest of them. */
export type PostCommentThreads = {
  /**
   * Under a tag filter: more candidate conversations exist than the cap, so
   * only the newest {@link MAX_COMMENT_THREADS_PER_READ} were checked for the
   * tags. Always `false` without one (a full result is then itself the cap).
   */
  candidatesCapped: boolean
  threads: PostCommentThread[]
}

/**
 * The contact has every one of `tagIds` (live tags only). Correlated with the
 * candidate conversation's contact, so the work is a probe per candidate
 * thread (at most a few ids by the `(contactId, tagId)` primary key of
 * `ContactToTag`) and never grows with how many contacts carry the tag. The ids
 * travel as one bound array parameter. Callers pass at least one distinct tag.
 */
const hasAllTags = (contactId: AnyPgColumn, tagIds: string[]) =>
  sql<boolean>`(
    SELECT count(*)
    FROM ${contactsToTagsModel}
    INNER JOIN ${tagModel} ON ${tagModel.id} = ${contactsToTagsModel.tagId}
    WHERE ${contactsToTagsModel.contactId} = ${contactId}
      AND ${anyOf(contactsToTagsModel.tagId, tagIds)}
      AND ${tagModel.deletedAt} IS NULL
  ) = ${tagIds.length}`

/** Drops a conversation with no post id (never the case for a post thread). */
const withPostIds = <Row extends { postExternalId: string | null }>(
  rows: Row[],
): (Omit<Row, "postExternalId"> & { postExternalId: string })[] =>
  rows.flatMap((row) =>
    row.postExternalId === null
      ? []
      : [{ ...row, postExternalId: row.postExternalId }],
  )

/** The conversation columns a post-thread match reads; the caller's table alias decides which. */
export type PostThreadColumns = { contactId: AnyColumn; sourceId: AnyColumn }

/**
 * The conversation is a comment thread under `post`: its `sourceId` is the
 * post's external id AND its contact has a `ContactInbox` in the post's inbox.
 * The inbox check is a semi-join (`EXISTS`), so a contact with several rows in
 * the inbox, or a post id shared by two inboxes, still counts once. Shared by
 * the comment reader and the inbox list so the two cannot drift.
 */
export const postThreadMatchesSql = (
  post: PostThreadKey,
  columns: PostThreadColumns,
): SQL<boolean> =>
  sql<boolean>`(${columns.sourceId} = ${post.externalPostId} AND EXISTS (
    SELECT 1 FROM ${contactInboxModel}
    WHERE ${contactInboxModel.contactId} = ${columns.contactId}
      AND ${contactInboxModel.inboxId} = ${post.inboxId}
  ))`

export const postCommentRepository = {
  /**
   * The conversations holding the comments of the given posts: every
   * conversation whose `sourceId` is a post's external id and whose contact has
   * a `ContactInbox` in that post's inbox (the partial `(workspaceId, sourceId)`
   * index serves the lookup). The inbox check is a semi-join (`EXISTS`), so a
   * contact with several rows in the inbox, or a post id shared by two inboxes,
   * still yields each conversation once before the cap. Newest-active first, at
   * most {@link MAX_COMMENT_THREADS_PER_READ} in total.
   *
   * `allTagIds` filters the NEWEST candidates, never all of them: the query is
   * the same newest-first top-N as without tags (one row more, to tell whether
   * older candidates exist) and the all-of tag check is a selected column the
   * LIMIT keeps down to those rows, so the per-contact probes are bounded by
   * the cap however many conversations the posts have or few of them match.
   * `candidatesCapped` says the older ones were not checked.
   */
  async findThreads(
    input: {
      /** Only threads of contacts that have every one of these tags (among the newest candidates). */
      allTagIds?: string[]
      /** Most threads (candidates) read; defaults to {@link MAX_COMMENT_THREADS_PER_READ}. */
      maxThreads?: number
      posts: PostThreadKey[]
      workspaceId: string
    },
    tx: DatabaseClient = db,
  ): Promise<PostCommentThreads> {
    if (input.posts.length === 0) {
      return { candidatesCapped: false, threads: [] }
    }
    const maxThreads = input.maxThreads ?? MAX_COMMENT_THREADS_PER_READ
    const postMatches = or(
      ...input.posts.map((post) =>
        postThreadMatchesSql(post, {
          contactId: conversationModel.contactId,
          sourceId: conversationModel.sourceId,
        }),
      ),
    )
    const where = and(
      eq(conversationModel.workspaceId, input.workspaceId),
      postMatches,
    )
    const newestFirst = [
      sql`${conversationModel.lastActivityAt} DESC NULLS LAST`,
      desc(conversationModel.id),
    ] as const
    const allTagIds = unique(input.allTagIds ?? [])
    if (allTagIds.length === 0) {
      const rows = await tx
        .select({
          contactId: conversationModel.contactId,
          id: conversationModel.id,
          postExternalId: conversationModel.sourceId,
        })
        .from(conversationModel)
        .where(where)
        .orderBy(...newestFirst)
        .limit(maxThreads)
      return { candidatesCapped: false, threads: withPostIds(rows) }
    }
    // The same newest-first query as without tags, one row longer (the extra
    // row only tells whether more candidates exist), plus the tag check as a
    // selected column: it is evaluated for the rows the LIMIT keeps, never for
    // every conversation of the posts.
    const rows = await tx
      .select({
        contactId: conversationModel.contactId,
        id: conversationModel.id,
        matchesTags: hasAllTags(conversationModel.contactId, allTagIds),
        postExternalId: conversationModel.sourceId,
      })
      .from(conversationModel)
      .where(where)
      .orderBy(...newestFirst)
      .limit(maxThreads + 1)
    return {
      candidatesCapped: rows.length > maxThreads,
      threads: withPostIds(
        rows
          .slice(0, maxThreads)
          .filter((row) => row.matchesTags === true)
          .map(({ contactId, id, postExternalId }) => ({
            contactId,
            id,
            postExternalId,
          })),
      ),
    }
  },

  /**
   * The `ContactInbox` rows of the given contacts in the given inboxes (the
   * posts' own, hence the workspace's), in one query with one array parameter
   * per list. A comment is read only where its
   * `contactInboxId` is one of these and is attributed to the post of that
   * row's inbox, so a contact merged across inboxes never mixes them.
   */
  async findContactInboxes(
    input: { contactIds: string[]; inboxIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<CommenterContactInbox[]> {
    if (input.contactIds.length === 0 || input.inboxIds.length === 0) {
      return []
    }
    return await tx
      .select({
        contactId: contactInboxModel.contactId,
        id: contactInboxModel.id,
        inboxId: contactInboxModel.inboxId,
      })
      .from(contactInboxModel)
      .where(
        and(
          anyOf(contactInboxModel.contactId, unique(input.contactIds)),
          anyOf(contactInboxModel.inboxId, unique(input.inboxIds)),
        ),
      )
  },

  /**
   * The name of the member each given conversation is assigned to, one query
   * for the whole page; conversations with no assignee are absent.
   */
  async findAssigneeNames(
    input: { conversationIds: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<{ conversationId: string; name: string }[]> {
    const conversationIds = unique(input.conversationIds)
    if (conversationIds.length === 0) {
      return []
    }
    const rows = await tx
      .select({
        conversationId: conversationModel.id,
        email: userModel.email,
        name: userModel.name,
      })
      .from(conversationModel)
      .innerJoin(userModel, eq(userModel.id, conversationModel.assignedUserId))
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          anyOf(conversationModel.id, conversationIds),
        ),
      )
    return rows.map((row) => ({
      conversationId: row.conversationId,
      name: row.name ?? row.email,
    }))
  },

  /**
   * Name, avatar, phone number, email and tags of the given contacts, two queries for
   * the whole page (never one per comment). A soft-deleted tag is not shown.
   */
  async findCommenters(
    input: { contactIds: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<PostCommenter[]> {
    const contactIds = Array.from(new Set(input.contactIds))
    if (contactIds.length === 0) {
      return []
    }
    const [contacts, tags] = await Promise.all([
      tx
        .select({
          avatar: contactModel.avatar,
          email: contactModel.email,
          id: contactModel.id,
          name: contactModel.fullName,
          phoneNumber: contactModel.phoneNumber,
        })
        .from(contactModel)
        .where(
          and(
            eq(contactModel.workspaceId, input.workspaceId),
            anyOf(contactModel.id, contactIds),
          ),
        ),
      tx
        .select({
          contactId: contactsToTagsModel.contactId,
          id: tagModel.id,
          name: tagModel.name,
        })
        .from(contactsToTagsModel)
        .innerJoin(tagModel, eq(tagModel.id, contactsToTagsModel.tagId))
        .where(
          and(
            anyOf(contactsToTagsModel.contactId, contactIds),
            eq(tagModel.workspaceId, input.workspaceId),
            isNull(tagModel.deletedAt),
          ),
        ),
    ])
    const tagsByContact = new Map<string, { id: string; name: string }[]>()
    for (const tag of tags) {
      const list = tagsByContact.get(tag.contactId) ?? []
      list.push({ id: tag.id, name: tag.name })
      tagsByContact.set(tag.contactId, list)
    }
    return contacts.map((contact) => ({
      ...contact,
      tags: tagsByContact.get(contact.id) ?? [],
    }))
  },
}
