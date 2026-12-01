import { createId } from "@chatbotx.io/utils"
import { and, type DatabaseClient, db, eq, inArray } from "../../client"
import { channelPostAuthorModel, inboxModel } from "../../schema"

/** Most creators one call creates or reads: a posts list page shows fewer. */
export const MAX_CHANNEL_POST_AUTHORS = 100

export type ChannelPostAuthorKey = { externalId: string; inboxId: string }

export type ChannelPostAuthorRow = {
  avatar: string | null
  avatarFetchedAt: Date | null
  externalId: string
  id: string
  inboxId: string
}

/** The same key for a creator on an inbox, wherever it comes from. */
export const channelPostAuthorKey = (author: ChannelPostAuthorKey): string =>
  `${author.inboxId}:${author.externalId}`

const ROW_COLUMNS = {
  avatar: channelPostAuthorModel.avatar,
  avatarFetchedAt: channelPostAuthorModel.avatarFetchedAt,
  externalId: channelPostAuthorModel.externalId,
  id: channelPostAuthorModel.id,
  inboxId: channelPostAuthorModel.inboxId,
}

export const channelPostAuthorRepository = {
  /**
   * The rows of these creators, creating the missing ones (idempotent). Only
   * inboxes of the workspace get a row; at most `MAX_CHANNEL_POST_AUTHORS`
   * creators are read.
   */
  async ensureMany(
    input: { authors: readonly ChannelPostAuthorKey[]; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<ChannelPostAuthorRow[]> {
    const authors = [
      ...new Map(
        input.authors.map((author) => [channelPostAuthorKey(author), author]),
      ).values(),
    ].slice(0, MAX_CHANNEL_POST_AUTHORS)
    if (authors.length === 0) {
      return []
    }
    const inboxIds = [...new Set(authors.map((author) => author.inboxId))]
    const inboxes = await tx
      .select({ id: inboxModel.id })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.workspaceId, input.workspaceId),
          inArray(inboxModel.id, inboxIds),
        ),
      )
    const ownInboxIds = new Set(inboxes.map((inbox) => inbox.id))
    const ownAuthors = authors.filter((author) =>
      ownInboxIds.has(author.inboxId),
    )
    if (ownAuthors.length === 0) {
      return []
    }
    await tx
      .insert(channelPostAuthorModel)
      .values(
        ownAuthors.map((author) => ({
          externalId: author.externalId,
          id: createId(),
          inboxId: author.inboxId,
          workspaceId: input.workspaceId,
        })),
      )
      .onConflictDoNothing({
        target: [
          channelPostAuthorModel.inboxId,
          channelPostAuthorModel.externalId,
        ],
      })
    const wanted = new Set(ownAuthors.map(channelPostAuthorKey))
    const rows = await tx
      .select(ROW_COLUMNS)
      .from(channelPostAuthorModel)
      .where(
        and(
          eq(channelPostAuthorModel.workspaceId, input.workspaceId),
          inArray(channelPostAuthorModel.inboxId, [...ownInboxIds]),
          inArray(channelPostAuthorModel.externalId, [
            ...new Set(ownAuthors.map((author) => author.externalId)),
          ]),
        ),
      )
    return rows.filter((row) => wanted.has(channelPostAuthorKey(row)))
  },

  /** One creator row of the workspace, or null. */
  async findById(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<ChannelPostAuthorRow | null> {
    const [row] = await tx
      .select(ROW_COLUMNS)
      .from(channelPostAuthorModel)
      .where(
        and(
          eq(channelPostAuthorModel.id, input.id),
          eq(channelPostAuthorModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * Records a picture fetch: `avatar` replaces the stored path only when a new
   * copy was stored, so a failed refresh keeps the last good picture.
   */
  async recordAvatarFetch(
    input: {
      avatar: string | null
      fetchedAt: Date
      id: string
      workspaceId: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(channelPostAuthorModel)
      .set({
        ...(input.avatar === null ? {} : { avatar: input.avatar }),
        avatarFetchedAt: input.fetchedAt,
      })
      .where(
        and(
          eq(channelPostAuthorModel.id, input.id),
          eq(channelPostAuthorModel.workspaceId, input.workspaceId),
        ),
      )
      .returning({ id: channelPostAuthorModel.id })
    return rows.length > 0
  },
}
