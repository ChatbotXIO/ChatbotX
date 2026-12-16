import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  not,
  or,
  type SQL,
  sql,
} from "../../client"
import type { MediaLibraryFileStatus } from "../../partials/media-library-file"
import type {
  SocialPostApprovalState,
  SocialPostMediaFilter,
  SocialPostStatus,
} from "../../partials/social-post"
import {
  inboxModel,
  mediaLibraryFileModel,
  postTopicModel,
  publishDestinationModel,
  socialAccountDestinationModel,
  socialPostMediaModel,
  socialPostModel,
  socialPostTargetMediaModel,
  socialPostTargetModel,
  socialPostToPostTopicModel,
} from "../../schema"
import { likeContains } from "../../utils"
import { publishDestinationRepository } from "../publish-destination/repository"
import { publishDestinationStateRepository } from "../publish-destination/state"
import { aiSeriesTemplateExists } from "./ai-series"
import { socialPostApprovalRepository } from "./approval"
import { bucketCondition, countBuckets } from "./buckets"

export {
  EDITABLE_POST_STATUSES,
  type SocialMediaInsert,
  type SocialPostInsert,
  type SocialPostListCursor,
  type SocialPostListFilters,
  type SocialPostTargetInsert,
  type SocialPostTargetPatch,
} from "./columns"

import {
  EDITABLE_POST_STATUSES,
  mediaColumns,
  postColumns,
  type SocialMediaInsert,
  type SocialPostInsert,
  type SocialPostListCursor,
  type SocialPostListFilters,
  type SocialPostTargetInsert,
  type SocialPostTargetPatch,
  targetColumns,
  targetDestinationJoins,
} from "./columns"

/** A post row; `aiStudio` is only there for the single-post read and the "in progress" list. */
export type SocialPostRow = Omit<
  NonNullable<
    Awaited<ReturnType<typeof socialPostRepository.findForWorkspace>>
  >,
  "aiStudio"
> & { aiStudio?: unknown }
export type SocialPostTargetRow = Awaited<
  ReturnType<typeof socialPostRepository.listTargets>
>[number]
export type SocialPostMediaRow = Awaited<
  ReturnType<typeof socialPostRepository.listPostMedia>
>[number]
export type SocialPostTargetMediaRow = Awaited<
  ReturnType<typeof socialPostRepository.listTargetMedia>
>[number]
export type SocialPostTopicRow = Awaited<
  ReturnType<typeof socialPostRepository.listTopics>
>[number]

/** Whether a post has a shared file (of `kind`, when given). */
const hasMedia = (kind?: "image" | "video"): SQL =>
  exists(
    db
      .select({ one: sql`1` })
      .from(socialPostMediaModel)
      .where(
        and(
          eq(socialPostMediaModel.socialPostId, socialPostModel.id),
          kind ? eq(socialPostMediaModel.kind, kind) : undefined,
        ),
      ),
  )

/** A post is in exactly one of the three groups: one video makes it a video post. */
const mediaKindCondition = (kind: SocialPostMediaFilter): SQL | undefined => {
  switch (kind) {
    case "video":
      return hasMedia("video")
    case "image":
      return and(hasMedia("image"), not(hasMedia("video")))
    default:
      return not(hasMedia())
  }
}

const listConditions = (
  workspaceId: string,
  filters: SocialPostListFilters,
): SQL[] => {
  const conditions: (SQL | undefined)[] = [
    eq(socialPostModel.workspaceId, workspaceId),
    // An AI series' template post only holds its destinations: it is not a post
    // of the seller's, so no list, count or calendar shows it.
    not(aiSeriesTemplateExists()),
  ]
  if (filters.aiStudio === "guided") {
    conditions.push(
      eq(socialPostModel.status, "draft"),
      sql`(${socialPostModel.aiStudio} -> 'guided') IS NOT NULL`,
    )
  }
  if (filters.createdByIds?.length) {
    conditions.push(inArray(socialPostModel.createdById, filters.createdByIds))
  }
  if (filters.mediaKinds?.length) {
    conditions.push(
      or(...filters.mediaKinds.map((kind) => mediaKindCondition(kind))),
    )
  }
  if (filters.statuses?.length) {
    conditions.push(inArray(socialPostModel.status, filters.statuses))
  }
  if (filters.bucket) {
    conditions.push(bucketCondition(filters.bucket, workspaceId))
  }
  if (filters.from || filters.to) {
    // The calendar's meaning of a post's time: some destination's effective
    // time (published, else scheduled) falls inside the range.
    const inRange: SQL[] = [
      eq(socialPostTargetModel.socialPostId, socialPostModel.id),
      eq(socialPostTargetModel.workspaceId, workspaceId),
    ]
    if (filters.from) {
      inRange.push(
        sql`COALESCE(${socialPostTargetModel.publishedAt}, ${socialPostTargetModel.scheduledAt}) >= ${filters.from.toISOString()}::timestamptz`,
      )
    }
    if (filters.to) {
      inRange.push(
        sql`COALESCE(${socialPostTargetModel.publishedAt}, ${socialPostTargetModel.scheduledAt}) <= ${filters.to.toISOString()}::timestamptz`,
      )
    }
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(socialPostTargetModel)
          .where(and(...inRange)),
      ),
    )
  }
  if (filters.search) {
    conditions.push(
      or(
        ilike(socialPostModel.text, likeContains(filters.search)),
        ilike(socialPostModel.linkUrl, likeContains(filters.search)),
      ),
    )
  }
  if (filters.providers?.length) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(socialPostTargetModel)
          .where(
            and(
              eq(socialPostTargetModel.socialPostId, socialPostModel.id),
              eq(socialPostTargetModel.workspaceId, workspaceId),
              inArray(socialPostTargetModel.provider, filters.providers),
            ),
          ),
      ),
    )
  }
  if (filters.destinationIds?.length) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(socialPostTargetModel)
          .where(
            and(
              eq(socialPostTargetModel.socialPostId, socialPostModel.id),
              eq(socialPostTargetModel.workspaceId, workspaceId),
              inArray(
                socialPostTargetModel.publishDestinationId,
                filters.destinationIds,
              ),
            ),
          ),
      ),
    )
  }
  if (filters.inboxIds?.length) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(socialPostTargetModel)
          .innerJoin(
            publishDestinationModel,
            and(
              eq(
                publishDestinationModel.id,
                socialPostTargetModel.publishDestinationId,
              ),
              eq(publishDestinationModel.workspaceId, workspaceId),
            ),
          )
          .where(
            and(
              eq(socialPostTargetModel.socialPostId, socialPostModel.id),
              eq(socialPostTargetModel.workspaceId, workspaceId),
              inArray(publishDestinationModel.inboxId, filters.inboxIds),
            ),
          ),
      ),
    )
  }
  if (filters.topicIds?.length) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(socialPostToPostTopicModel)
          .innerJoin(
            postTopicModel,
            and(
              eq(postTopicModel.id, socialPostToPostTopicModel.postTopicId),
              eq(postTopicModel.workspaceId, workspaceId),
            ),
          )
          .where(
            and(
              eq(socialPostToPostTopicModel.socialPostId, socialPostModel.id),
              inArray(socialPostToPostTopicModel.postTopicId, filters.topicIds),
            ),
          ),
      ),
    )
  }
  return conditions.filter((condition): condition is SQL => Boolean(condition))
}

/**
 * Whether the library file behind a media row was made by an AI. Read here,
 * with the media itself, so the publisher learns it without another query; a
 * row with no library file (an upload that never entered the library) is
 * never AI.
 */
const aiGeneratedOf = () =>
  sql<boolean>`coalesce(${mediaLibraryFileModel.aiGenerated}, false)`

/** The library file's normalization status, read with the media (a row with no library file is `ready`). */
const fileStatusOf = () =>
  sql<MediaLibraryFileStatus>`coalesce(${mediaLibraryFileModel.status}, 'ready')`
const fileStatusReasonOf = () =>
  sql<string | null>`${mediaLibraryFileModel.statusReason}`

/**
 * The media columns with the library file's CURRENT object (path, type, size,
 * picture size, length) winning over the copy the post took when the file was
 * attached. Normalization replaces the object after a post may already hold
 * the old path, so publish and the issue checks read the file, not the copy.
 */
const currentMediaColumns = (
  table: typeof socialPostMediaModel | typeof socialPostTargetMediaModel,
) => ({
  ...mediaColumns(table),
  durationMs: sql<
    number | null
  >`coalesce(${mediaLibraryFileModel.durationMs}, ${table.durationMs})`,
  height: sql<
    number | null
  >`coalesce(${mediaLibraryFileModel.height}, ${table.height})`,
  mimeType: sql<string>`coalesce(${mediaLibraryFileModel.mimeType}, ${table.mimeType})`,
  path: sql<string>`coalesce(${mediaLibraryFileModel.path}, ${table.path})`,
  size: sql<number>`coalesce(${mediaLibraryFileModel.size}, ${table.size})`,
  width: sql<
    number | null
  >`coalesce(${mediaLibraryFileModel.width}, ${table.width})`,
})

const mediaFileJoin = (
  table: typeof socialPostMediaModel | typeof socialPostTargetMediaModel,
  workspaceId: string,
) =>
  and(
    eq(mediaLibraryFileModel.id, table.mediaLibraryFileId),
    eq(mediaLibraryFileModel.workspaceId, workspaceId),
  )

export const socialPostRepository = {
  /**
   * Inserts the post, or returns `null` when it conflicts with a unique key (the
   * caller's idempotency key already created one). The unique index decides the
   * winner of two concurrent creates.
   */
  async insertPost(
    values: SocialPostInsert,
    tx: DatabaseClient = db,
  ): Promise<{ id: string } | null> {
    const [row] = await tx
      .insert(socialPostModel)
      .values(values)
      .onConflictDoNothing()
      .returning({ id: socialPostModel.id })
    return row ?? null
  },

  async findByIdempotencyKey(
    input: { idempotencyKey: string; workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({
        id: socialPostModel.id,
        idempotencyRequestHash: socialPostModel.idempotencyRequestHash,
      })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.workspaceId, input.workspaceId),
          eq(socialPostModel.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async findForWorkspace(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({ ...postColumns(), aiStudio: socialPostModel.aiStudio })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** Locks the post row for the rest of the transaction: edits of one post serialise. */
  async lockForUpdate(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<{
    approvalSlotAt: Date | null
    approvalState: SocialPostApprovalState | null
    id: string
    linkUrl: string | null
    status: SocialPostStatus
    updatedAt: Date
  } | null> {
    const [row] = await tx
      .select({
        approvalSlotAt: socialPostModel.approvalSlotAt,
        approvalState: socialPostModel.approvalState,
        id: socialPostModel.id,
        linkUrl: socialPostModel.linkUrl,
        status: socialPostModel.status,
        updatedAt: socialPostModel.updatedAt,
      })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
      .for("update")
    return row ?? null
  },

  /**
   * The destinations of the workspace's most recent post (by creation, as the
   * list orders them, so never an AI series' template), or none when it has no post yet. One statement; the
   * `(workspaceId, createdAt, id)` index finds the post.
   */
  async latestPostDestinationIds(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const latest = tx
      .select({ id: socialPostModel.id })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.workspaceId, input.workspaceId),
          not(aiSeriesTemplateExists()),
        ),
      )
      .orderBy(desc(socialPostModel.createdAt), desc(socialPostModel.id))
      .limit(1)
    const rows = await tx
      .selectDistinct({ id: socialPostTargetModel.publishDestinationId })
      .from(socialPostTargetModel)
      .where(
        and(
          eq(socialPostTargetModel.workspaceId, input.workspaceId),
          inArray(socialPostTargetModel.socialPostId, latest),
        ),
      )
    return rows.map((row) => row.id)
  },

  /** One page of posts, newest first; `limit` rows plus one to know whether more follow. */
  async list(
    input: {
      cursor?: SocialPostListCursor
      filters: SocialPostListFilters
      limit: number
      workspaceId: string
    },
    tx: DatabaseClient = db,
  ) {
    const conditions = listConditions(input.workspaceId, input.filters)
    if (input.cursor) {
      conditions.push(
        sql`(${socialPostModel.createdAt}, ${socialPostModel.id}) < (${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::bigint)`,
      )
    }
    return await tx
      .select({
        ...postColumns(),
        // Only the "in progress" list shows what the guided flow kept.
        ...(input.filters.aiStudio === "guided"
          ? { aiStudio: socialPostModel.aiStudio }
          : {}),
      })
      .from(socialPostModel)
      .where(and(...conditions))
      .orderBy(desc(socialPostModel.createdAt), desc(socialPostModel.id))
      .limit(input.limit + 1)
  },

  /**
   * How many posts each bucket holds, in one grouped statement. Narrowed by the
   * destination-like filters of the list (network, destination, inbox, topic,
   * text); the state and time filters are what the buckets and the date range
   * replace, so they are ignored here.
   */
  async countByBucket(input: {
    filters: SocialPostListFilters
    workspaceId: string
  }) {
    const {
      bucket: _b,
      from: _f,
      statuses: _s,
      to: _t,
      ...narrowing
    } = input.filters
    return await countBuckets(
      input.workspaceId,
      listConditions(input.workspaceId, narrowing),
    )
  },

  async listTargets(
    input: { postIds: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    if (input.postIds.length === 0) {
      return []
    }
    const joins = targetDestinationJoins(input.workspaceId)
    return await tx
      .select(targetColumns())
      .from(socialPostTargetModel)
      .innerJoin(publishDestinationModel, joins.binding)
      .leftJoin(inboxModel, joins.inbox)
      .leftJoin(socialAccountDestinationModel, joins.socialDestination)
      .where(
        and(
          eq(socialPostTargetModel.workspaceId, input.workspaceId),
          sql`${socialPostTargetModel.socialPostId} = ANY(${sql.param(input.postIds)}::bigint[])`,
        ),
      )
      .orderBy(socialPostTargetModel.createdAt, socialPostTargetModel.id)
  },

  async listPostMedia(
    input: { postIds: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    if (input.postIds.length === 0) {
      return []
    }
    return await tx
      .select({
        ...currentMediaColumns(socialPostMediaModel),
        socialPostId: socialPostMediaModel.socialPostId,
        aiGenerated: aiGeneratedOf(),
        fileStatus: fileStatusOf(),
        fileStatusReason: fileStatusReasonOf(),
      })
      .from(socialPostMediaModel)
      .leftJoin(
        mediaLibraryFileModel,
        mediaFileJoin(socialPostMediaModel, input.workspaceId),
      )
      .where(
        and(
          eq(socialPostMediaModel.workspaceId, input.workspaceId),
          sql`${socialPostMediaModel.socialPostId} = ANY(${sql.param(input.postIds)}::bigint[])`,
        ),
      )
      .orderBy(socialPostMediaModel.socialPostId, socialPostMediaModel.position)
  },

  async listTargetMedia(
    input: { targetIds: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    if (input.targetIds.length === 0) {
      return []
    }
    return await tx
      .select({
        ...currentMediaColumns(socialPostTargetMediaModel),
        socialPostTargetId: socialPostTargetMediaModel.socialPostTargetId,
        aiGenerated: aiGeneratedOf(),
        fileStatus: fileStatusOf(),
        fileStatusReason: fileStatusReasonOf(),
      })
      .from(socialPostTargetMediaModel)
      .leftJoin(
        mediaLibraryFileModel,
        mediaFileJoin(socialPostTargetMediaModel, input.workspaceId),
      )
      .where(
        and(
          eq(socialPostTargetMediaModel.workspaceId, input.workspaceId),
          sql`${socialPostTargetMediaModel.socialPostTargetId} = ANY(${sql.param(input.targetIds)}::bigint[])`,
        ),
      )
      .orderBy(
        socialPostTargetMediaModel.socialPostTargetId,
        socialPostTargetMediaModel.position,
      )
  },

  async listTopics(
    input: { postIds: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    if (input.postIds.length === 0) {
      return []
    }
    return await tx
      .select({
        color: postTopicModel.color,
        id: postTopicModel.id,
        name: postTopicModel.name,
        socialPostId: socialPostToPostTopicModel.socialPostId,
      })
      .from(socialPostToPostTopicModel)
      .innerJoin(
        postTopicModel,
        eq(postTopicModel.id, socialPostToPostTopicModel.postTopicId),
      )
      .where(
        and(
          eq(postTopicModel.workspaceId, input.workspaceId),
          sql`${socialPostToPostTopicModel.socialPostId} = ANY(${sql.param(input.postIds)}::bigint[])`,
        ),
      )
      .orderBy(postTopicModel.name, postTopicModel.id)
  },

  /** Topics of this workspace among `ids`: a foreign id is simply not returned. */
  async findTopicIds(
    input: { ids: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    if (input.ids.length === 0) {
      return []
    }
    const rows = await tx
      .select({ id: postTopicModel.id })
      .from(postTopicModel)
      .where(
        and(
          eq(postTopicModel.workspaceId, input.workspaceId),
          sql`${postTopicModel.id} = ANY(${sql.param(input.ids)}::bigint[])`,
        ),
      )
    return rows.map((row) => row.id)
  },

  /**
   * The destinations of this workspace among `ids` with the state the rules
   * need. A destination of another workspace is not returned.
   */
  async findDestinations(
    input: { ids: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    if (input.ids.length === 0) {
      return []
    }
    const rows = await publishDestinationStateRepository.list(
      { ids: input.ids, workspaceId: input.workspaceId },
      tx,
    )
    return rows.map((row) => ({
      id: row.id,
      inboxId: row.inboxId,
      provider: row.provider,
      publisherKey: row.publisherKey,
      socialAccountId: row.socialAccountId,
      state: row.state,
      viaFacebook: row.viaFacebook,
    }))
  },

  async insertTargets(rows: SocialPostTargetInsert[], tx: DatabaseClient) {
    if (rows.length === 0) {
      return
    }
    // Every destination must belong to the workspace of the row that names it.
    for (const workspaceId of new Set(rows.map((row) => row.workspaceId))) {
      await publishDestinationRepository.assertInWorkspace(
        {
          ids: rows
            .filter((row) => row.workspaceId === workspaceId)
            .map((row) => row.publishDestinationId),
          workspaceId,
        },
        tx,
      )
    }
    await tx.insert(socialPostTargetModel).values(rows)
  },

  async insertPostMedia(
    input: { rows: SocialMediaInsert[]; socialPostId: string },
    tx: DatabaseClient,
  ) {
    if (input.rows.length > 0) {
      await tx.insert(socialPostMediaModel).values(
        input.rows.map((row) => ({
          ...row,
          socialPostId: input.socialPostId,
        })),
      )
    }
  },

  async insertTargetMedia(
    input: { rows: SocialMediaInsert[]; socialPostTargetId: string },
    tx: DatabaseClient,
  ) {
    if (input.rows.length > 0) {
      await tx.insert(socialPostTargetMediaModel).values(
        input.rows.map((row) => ({
          ...row,
          socialPostTargetId: input.socialPostTargetId,
        })),
      )
    }
  },

  async replaceTopics(
    input: { postTopicIds: string[]; socialPostId: string },
    tx: DatabaseClient,
  ) {
    await tx
      .delete(socialPostToPostTopicModel)
      .where(eq(socialPostToPostTopicModel.socialPostId, input.socialPostId))
    if (input.postTopicIds.length > 0) {
      await tx.insert(socialPostToPostTopicModel).values(
        input.postTopicIds.map((postTopicId) => ({
          postTopicId,
          socialPostId: input.socialPostId,
        })),
      )
    }
  },

  async deletePostMedia(
    input: { socialPostId: string; workspaceId: string },
    tx: DatabaseClient,
  ) {
    await tx
      .delete(socialPostMediaModel)
      .where(
        and(
          eq(socialPostMediaModel.socialPostId, input.socialPostId),
          eq(socialPostMediaModel.workspaceId, input.workspaceId),
        ),
      )
  },

  async deleteTargetMedia(
    input: { socialPostTargetId: string; workspaceId: string },
    tx: DatabaseClient,
  ) {
    await tx
      .delete(socialPostTargetMediaModel)
      .where(
        and(
          eq(
            socialPostTargetMediaModel.socialPostTargetId,
            input.socialPostTargetId,
          ),
          eq(socialPostTargetMediaModel.workspaceId, input.workspaceId),
        ),
      )
  },

  /** Pending targets of the post whose destination is not in `keepDestinationIds` are removed. */
  async deleteTargetsExcept(
    input: {
      keepDestinationIds: string[]
      socialPostId: string
      workspaceId: string
    },
    tx: DatabaseClient,
  ) {
    await tx
      .delete(socialPostTargetModel)
      .where(
        and(
          eq(socialPostTargetModel.socialPostId, input.socialPostId),
          eq(socialPostTargetModel.workspaceId, input.workspaceId),
          eq(socialPostTargetModel.status, "pending"),
          input.keepDestinationIds.length > 0
            ? sql`${socialPostTargetModel.publishDestinationId} <> ALL(${sql.param(input.keepDestinationIds)}::bigint[])`
            : undefined,
        ),
      )
  },

  async updateTarget(
    input: {
      id: string
      patch: Partial<SocialPostTargetPatch>
      workspaceId: string
    },
    tx: DatabaseClient,
  ) {
    await tx
      .update(socialPostTargetModel)
      .set({ ...input.patch, updatedAt: new Date() })
      .where(
        and(
          eq(socialPostTargetModel.id, input.id),
          eq(socialPostTargetModel.workspaceId, input.workspaceId),
        ),
      )
  },

  /**
   * Edits the post's shared fields while it is still editable. `false` means the
   * post is gone or already past editing.
   */
  async updateEditable(
    input: {
      id: string
      linkUrl?: string | null
      text?: string | null
      workspaceId: string
    },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const changes: { linkUrl?: string | null; text?: string | null } = {}
    if (input.text !== undefined) {
      changes.text = input.text
    }
    if (input.linkUrl !== undefined) {
      changes.linkUrl = input.linkUrl
    }
    const rows = await tx
      .update(socialPostModel)
      .set({
        ...changes,
        // The guided flow's saved copy is of the text before this edit: it
        // writes `guided` again right after its own save.
        aiStudio: sql`NULLIF(${socialPostModel.aiStudio} - 'guided', '{}'::jsonb)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
          inArray(socialPostModel.status, [...EDITABLE_POST_STATUSES]),
        ),
      )
      .returning({ id: socialPostModel.id })
    return rows.length > 0
  },

  /** Deletes a draft with its targets, media and topic links (cascade). `false` when it is not a draft. */
  async deleteDraft(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    // Deleting a post nobody decided is a discard: its AI series run stays in
    // the history as `rejected` (the run's post link goes null with the post).
    return await tx.transaction(async (inner) => {
      // The post's row lock first, then its run's: the order of approve, the
      // expiry job and the foreign key's own cascade. Touching the run first
      // deadlocks with them (40P01).
      await inner
        .select({ id: socialPostModel.id })
        .from(socialPostModel)
        .where(
          and(
            eq(socialPostModel.id, input.id),
            eq(socialPostModel.workspaceId, input.workspaceId),
          ),
        )
        .for("update")
      await socialPostApprovalRepository.rejectRunOfUndecidedPost(input, inner)
      const rows = await inner
        .delete(socialPostModel)
        .where(
          and(
            eq(socialPostModel.id, input.id),
            eq(socialPostModel.workspaceId, input.workspaceId),
            eq(socialPostModel.status, "draft"),
          ),
        )
        .returning({ id: socialPostModel.id })
      return rows.length > 0
    })
  },
}
