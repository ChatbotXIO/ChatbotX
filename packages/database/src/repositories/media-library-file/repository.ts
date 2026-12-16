import {
  and,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  lt,
  type SQL,
  sql,
} from "../../client"
import type { MediaLibraryFileStatus } from "../../partials/media-library-file"
import {
  mediaLibraryFileModel,
  socialPostMediaModel,
  socialPostTargetMediaModel,
} from "../../schema"
import type { MediaLibraryFileModel } from "../../types"

export type MediaLibraryFileFolderCount = {
  folderId: string | null
  count: number
}

export const mediaLibraryFileRepository = {
  async findByPath(input: { workspaceId: string; path: string }) {
    const [file] = await db
      .select()
      .from(mediaLibraryFileModel)
      .where(
        and(
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          eq(mediaLibraryFileModel.path, input.path),
        ),
      )
      .limit(1)

    return file ?? null
  },

  async findById(input: { id: string; workspaceId: string }) {
    const [file] = await db
      .select()
      .from(mediaLibraryFileModel)
      .where(
        and(
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          eq(mediaLibraryFileModel.id, input.id),
        ),
      )
      .limit(1)

    return file ?? null
  },

  findByIds(
    input: { ids: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<MediaLibraryFileModel[]> {
    if (input.ids.length === 0) {
      return Promise.resolve([])
    }
    return tx
      .select()
      .from(mediaLibraryFileModel)
      .where(
        and(
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          inArray(mediaLibraryFileModel.id, input.ids),
        ),
      )
  },

  /**
   * Settles a file that is still `processing`. The `status = 'processing'`
   * condition is the whole concurrency story: a delete, a retry or a second
   * worker that got there first leaves 0 rows, and the caller drops its result.
   * `ready` also rewrites the copies of the file's metadata (and, after a
   * re-encode, path, type and size) that posts hold, in the same transaction.
   */
  async settleProcessing(
    input: {
      id: string
      result:
        | {
            kind: "ready"
            durationMs: number | null
            height: number | null
            /** Set when the object was replaced: the old one is kept (flows and saved replies hold its URL). */
            replacement?: {
              mimeType: string
              originalPath: string
              path: string
              size: number
            }
            width: number | null
          }
        | { kind: "failed"; reason: string }
      workspaceId: string
    },
    tx: DatabaseClient = db,
  ): Promise<MediaLibraryFileModel | null> {
    const { result } = input
    const [file] = await tx
      .update(mediaLibraryFileModel)
      .set(
        result.kind === "failed"
          ? { status: "failed", statusReason: result.reason }
          : {
              durationMs: result.durationMs,
              height: result.height,
              status: "ready",
              statusReason: null,
              width: result.width,
              ...result.replacement,
            },
      )
      .where(
        and(
          eq(mediaLibraryFileModel.id, input.id),
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          eq(mediaLibraryFileModel.status, "processing"),
        ),
      )
      .returning()
    if (file && result.kind === "ready") {
      // Posts read the file's current object through the join; these copies
      // keep the rest of the app that reads them in step, skipped files included.
      const copy = {
        durationMs: result.durationMs,
        height: result.height,
        width: result.width,
        ...(result.replacement && {
          mimeType: result.replacement.mimeType,
          path: result.replacement.path,
          size: result.replacement.size,
        }),
      }
      for (const model of [socialPostMediaModel, socialPostTargetMediaModel]) {
        await tx
          .update(model)
          .set(copy)
          .where(
            and(
              eq(model.workspaceId, input.workspaceId),
              eq(model.mediaLibraryFileId, input.id),
            ),
          )
      }
    }
    return file ?? null
  },

  /** A failed file goes back to `processing` (the seller asked to try again). */
  async resetFailedToProcessing(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<MediaLibraryFileModel | null> {
    const [file] = await tx
      .update(mediaLibraryFileModel)
      .set({ status: "processing", statusReason: null })
      .where(
        and(
          eq(mediaLibraryFileModel.id, input.id),
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          eq(mediaLibraryFileModel.status, "failed"),
        ),
      )
      .returning()
    return file ?? null
  },

  /**
   * The hourly sweep's pick: files stuck in `processing` for longer than
   * `olderThan` (every workspace), oldest first, and stamped `updatedAt = now`
   * in the same statement. The stamp moves them to the back of the queue, so a
   * file whose job the worker skips (a blocked owner) cannot hold the front of
   * every later sweep: each live file is picked again within a few sweeps.
   */
  async claimStuckProcessing(input: {
    limit: number
    olderThan: Date
  }): Promise<
    Pick<MediaLibraryFileModel, "id" | "mimeType" | "workspaceId">[]
  > {
    return await db.transaction(async (tx) => {
      const picked = await tx
        .select({ id: mediaLibraryFileModel.id })
        .from(mediaLibraryFileModel)
        .where(
          and(
            eq(mediaLibraryFileModel.status, "processing"),
            lt(mediaLibraryFileModel.updatedAt, input.olderThan),
          ),
        )
        .orderBy(mediaLibraryFileModel.updatedAt, mediaLibraryFileModel.id)
        .limit(input.limit)
        .for("update", { skipLocked: true })
      if (picked.length === 0) {
        return []
      }
      return await tx
        .update(mediaLibraryFileModel)
        .set({ updatedAt: sql`CURRENT_TIMESTAMP` })
        .where(
          inArray(
            mediaLibraryFileModel.id,
            picked.map((file) => file.id),
          ),
        )
        .returning({
          id: mediaLibraryFileModel.id,
          mimeType: mediaLibraryFileModel.mimeType,
          workspaceId: mediaLibraryFileModel.workspaceId,
        })
    })
  },

  async list(input: {
    workspaceId: string
    filter?: string | null
    folderId?: string | null
    search?: string | null
    fileType?: "image" | null
    page?: number
    perPage: number
  }): Promise<{ data: MediaLibraryFileModel[]; total: number }> {
    const conditions: SQL[] = [
      eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
    ]

    if (input.filter === "favourite") {
      conditions.push(eq(mediaLibraryFileModel.isFavourite, true))
    } else if (input.folderId) {
      conditions.push(eq(mediaLibraryFileModel.folderId, input.folderId))
    } else if (!input.filter) {
      conditions.push(isNull(mediaLibraryFileModel.folderId))
    }
    // `filter` "recent"/"all" deliberately falls through with no folder
    // condition: both mean "every file in the workspace", differing only in
    // sort. No filter and no folderId means root-level files only.

    if (input.search) {
      conditions.push(ilike(mediaLibraryFileModel.name, `%${input.search}%`))
    }

    if (input.fileType === "image") {
      conditions.push(ilike(mediaLibraryFileModel.mimeType, "image/%"))
    }

    const whereSQL = and(...conditions)

    // A file never opened counts from when it was added: sorted by the empty
    // `lastAccessedAt` alone it would stay above every file in use for good.
    const orderByColumn =
      input.filter === "recent"
        ? desc(
            sql`COALESCE(${mediaLibraryFileModel.lastAccessedAt}, ${mediaLibraryFileModel.createdAt})`,
          )
        : desc(mediaLibraryFileModel.createdAt)

    const page = input.page ?? 1

    const [data, total] = await Promise.all([
      db
        .select()
        .from(mediaLibraryFileModel)
        .where(whereSQL)
        .orderBy(orderByColumn)
        .limit(input.perPage)
        .offset((page - 1) * input.perPage),
      db.$count(mediaLibraryFileModel, whereSQL),
    ])

    return { data, total }
  },

  countByFolder(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<MediaLibraryFileFolderCount[]> {
    return tx
      .select({
        folderId: mediaLibraryFileModel.folderId,
        count: count(),
      })
      .from(mediaLibraryFileModel)
      .where(eq(mediaLibraryFileModel.workspaceId, input.workspaceId))
      .groupBy(mediaLibraryFileModel.folderId)
  },

  /** `status` is required: only `createFile` starts a file `processing`, every other insert says `ready`. */
  async create(
    values: typeof mediaLibraryFileModel.$inferInsert & {
      status: MediaLibraryFileStatus
    },
    tx: DatabaseClient = db,
  ): Promise<MediaLibraryFileModel> {
    const [file] = await tx
      .insert(mediaLibraryFileModel)
      .values(values)
      .returning()
    return file
  },

  /** Deletes the row and returns the object paths it held, read by the delete itself so a concurrent settle cannot slip a newer path past it. */
  async deleteById(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<Pick<MediaLibraryFileModel, "originalPath" | "path"> | null> {
    const [file] = await tx
      .delete(mediaLibraryFileModel)
      .where(
        and(
          eq(mediaLibraryFileModel.id, input.id),
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
        ),
      )
      .returning({
        originalPath: mediaLibraryFileModel.originalPath,
        path: mediaLibraryFileModel.path,
      })
    return file ?? null
  },

  /**
   * Deletes the row only when no social post (or target override) uses it, in
   * one transaction that first locks the row `FOR UPDATE`. A concurrent post
   * insert takes a `FOR KEY SHARE` lock on the row through the foreign key, so
   * it serialises with this: it either commits first and the check below sees
   * it (nothing is deleted), or this deletes first and its insert fails the
   * foreign key. Only the row is deleted; the storage object is left to the caller.
   */
  async deleteIfUnusedByPosts(input: {
    id: string
    workspaceId: string
  }): Promise<
    | { deleted: false }
    | { deleted: true; originalPath: string | null; path: string }
    | { deleted: false; missing: true }
  > {
    return await db.transaction(async (tx) => {
      const [file] = await tx
        .select()
        .from(mediaLibraryFileModel)
        .where(
          and(
            eq(mediaLibraryFileModel.id, input.id),
            eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          ),
        )
        .limit(1)
        .for("update")
      if (!file) {
        return { deleted: false, missing: true } as const
      }
      const [post, target] = await Promise.all([
        tx
          .select({ id: socialPostMediaModel.id })
          .from(socialPostMediaModel)
          .where(
            and(
              eq(socialPostMediaModel.workspaceId, input.workspaceId),
              eq(socialPostMediaModel.mediaLibraryFileId, input.id),
            ),
          )
          .limit(1),
        tx
          .select({ id: socialPostTargetMediaModel.id })
          .from(socialPostTargetMediaModel)
          .where(
            and(
              eq(socialPostTargetMediaModel.workspaceId, input.workspaceId),
              eq(socialPostTargetMediaModel.mediaLibraryFileId, input.id),
            ),
          )
          .limit(1),
      ])
      if (post.length > 0 || target.length > 0) {
        return { deleted: false } as const
      }
      await tx
        .delete(mediaLibraryFileModel)
        .where(
          and(
            eq(mediaLibraryFileModel.id, input.id),
            eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          ),
        )
      return {
        deleted: true,
        originalPath: file.originalPath,
        path: file.path,
      } as const
    })
  },

  /** Deletes the folder's files and returns the object paths they held, read by the delete itself. */
  async deleteByFolder(
    input: { workspaceId: string; folderId: string },
    tx: DatabaseClient = db,
  ): Promise<Pick<MediaLibraryFileModel, "originalPath" | "path">[]> {
    return await tx
      .delete(mediaLibraryFileModel)
      .where(
        and(
          eq(mediaLibraryFileModel.folderId, input.folderId),
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
        ),
      )
      .returning({
        originalPath: mediaLibraryFileModel.originalPath,
        path: mediaLibraryFileModel.path,
      })
  },

  async moveToFolder(
    input: { workspaceId: string; fileIds: string[]; folderId: string | null },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(mediaLibraryFileModel)
      .set({ folderId: input.folderId })
      .where(
        and(
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
          inArray(mediaLibraryFileModel.id, input.fileIds),
        ),
      )
  },

  async setFavourite(
    input: { id: string; workspaceId: string; isFavourite: boolean },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(mediaLibraryFileModel)
      .set({ isFavourite: input.isFavourite })
      .where(
        and(
          eq(mediaLibraryFileModel.id, input.id),
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
        ),
      )
  },

  async touchLastAccessedAt(
    input: { workspaceId: string; fileId: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(mediaLibraryFileModel)
      .set({ lastAccessedAt: sql`CURRENT_TIMESTAMP` })
      .where(
        and(
          eq(mediaLibraryFileModel.id, input.fileId),
          eq(mediaLibraryFileModel.workspaceId, input.workspaceId),
        ),
      )
  },
}
