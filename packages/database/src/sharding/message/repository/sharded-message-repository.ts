import {
  invalidateCacheByTags,
  distributedLock as redisDistributedLock,
  withCache,
} from "@chatbotx.io/redis"
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import {
  isMessageStorageError,
  MessageShardUnavailableError,
} from "../../../errors"
import { logger } from "../../../logger"
import type {
  AttachmentLookupRow,
  AttachmentParent,
  BulkCreateAttachmentInput,
  BulkPatchContentAttributesParams,
  CommentListFilter,
  CreateAttachmentInput,
  CreateMessageInput,
  CreateMessageResult,
  DistributedLock,
  EarliestContactMessage,
  EligibleDirectMessage,
  EmailParentRow,
  FindAIContextMessagesOptions,
  FindAttachmentByIdParams,
  FindEarliestContactMessagesParams,
  FindEmailParentParams,
  FindLastByConversationOptions,
  FindLastByConversationsOptions,
  FindManyByConversationOptions,
  FindManyByRefsParams,
  FindManyBySourceIdsParams,
  FindMessageByIdParams,
  FindOutgoingBeforeParams,
  FindRichResponseByButtonParams,
  FindThreadAnchorsBySourceIdsParams,
  FindTriggerMessageOptions,
  HardDeleteAllByContactInboxParams,
  HardDeleteAllByContactInboxResult,
  HasIncomingBeforeParams,
  IMessageRepository,
  LastMessageLookup,
  ListCommentsQuery,
  ListContactInboxMessagesQuery,
  ListConversationMessagesQuery,
  ListEligibleDirectMessagesParams,
  ListIncomingTextsByContactInboxParams,
  MessageForTranslation,
  MessageQuotaMarkerKey,
  MessageRef,
  MessageSourceRow,
  MessageTextWithFileTypes,
  MessageWithAttachments,
  OutgoingBotMessage,
  PaginatedComments,
  PaginatedMessages,
  Pagination,
  PaginationCursor,
  StoredMessageSourceRow,
  TranslationContextMessage,
  UpdateAttachmentParams,
} from "../../../repositories/message/message-repository"
import { compareEligibleDirectMessages } from "../../../repositories/message/message-repository"
import { getSafeSinceTime } from "../../../repositories/message/safe-since-time"
import type { RichResponseContentAttributes } from "../../../schema"
import { runWithStatementTimeout } from "../../../statement-timeout"
import type { AttachmentModel, MessageModel } from "../../../types"
import {
  endOfHour,
  rehydrateTimeRangeDates,
  type ShardConfig,
  startOfHour,
  withShardRetry,
} from "../../shared"
import type { MessageShardDatabaseClient } from "../client"
import type {
  MessageShardConnectionManager,
  ReadableShard,
  UnavailableShard,
} from "../connection-manager"
import type { MessageShardTimeRangeInfo } from "../registry"
import { attachmentModel, messageModel } from "../shard-schema"
import {
  ATTACHMENT_CREATED_AT_MARGIN_MS,
  attachmentsOfMessagesWhere,
  matchesCreatedAt,
} from "./attachment-scope"
import { compareBigintIds, compareIdDesc } from "./bigint-id-order"
import { eraseContactInboxFromShard } from "./contact-inbox-erase"
import {
  exactBoundFloor,
  queryEligibleDirectMessages,
} from "./eligible-direct-messages"
import { readLastMessagesFromShard } from "./last-messages"
import {
  withCreatedAt,
  withPrimaryKeyCollisionRecovery,
} from "./primary-key-collision"
import { wasIntelligenceSource } from "./source-change"
import {
  planBatchConversationFloors,
  planConversationFloors,
  type TimelinePlan,
} from "./timeline-reader/conversation-floor-plan"
import {
  type ReadTimelineParams,
  readTimeline,
  type TimelineEntry,
  type TimelinePage,
  type TimelineRow,
} from "./timeline-reader/read-timeline"
import {
  buildCommentWindowQuery,
  buildContactInboxWindowQuery,
  buildConversationWindowQuery,
  buildEarlierIncomingWindowQuery,
  buildIncomingTextWindowQuery,
  commentFilterConditions,
  createdAtExactSql,
  earliestContactGroups,
  earliestContactMessagesSql,
  type ListedIncomingText,
  type ListedMessageRow,
  planWindows,
  type WindowRequest,
  windowBounds,
} from "./timeline-reader/window-queries"

export { getSafeSinceTime } from "../../../repositories/message/safe-since-time"

/**
 * (workspaceId, conversationId, createdAt, id): the order the floor trigger
 * locks conversation rows in, which also keeps `createdAt` ascending inside one
 * conversation so its first row sets the floor and the rest only read it.
 */
const compareFloorLockOrder = (
  a: CreateMessageInput & { createdAt: Date },
  b: CreateMessageInput & { createdAt: Date },
): number =>
  compareBigintIds(a.workspaceId, b.workspaceId) ||
  compareBigintIds(a.conversationId, b.conversationId) ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  compareBigintIds(a.id ?? "0", b.id ?? "0")

const SHARD_RANGE_CACHE_TAG = "message-shard-range"
const SHARD_RANGE_CACHE_TTL_S = 30
const RICH_RESPONSE_FALLBACK_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000
// Echo dedup lookback. An outbound message we save is echoed back by the channel
// (Instagram/Messenger) seconds later carrying the same sourceId (mid). The dedup
// guard read must look back past the echo's own createdAt to find the already-saved
// row; a day comfortably covers channel echo latency plus webhook redelivery.
const ECHO_DEDUP_LOOKBACK_MS = 24 * 60 * 60 * 1000
const LIST_INCOMING_TEXTS_BATCH_SIZE = 1000

function dedupeShardsByPhysicalId<T extends { shard: { id: string } }>(
  shards: T[],
): T[] {
  const seen = new Set<string>()
  return shards.filter((shard) => {
    if (seen.has(shard.shard.id)) {
      return false
    }
    seen.add(shard.shard.id)
    return true
  })
}

function compareOutgoingDesc(
  a: OutgoingBotMessage,
  b: OutgoingBotMessage,
): number {
  if (a.createdAtExact !== b.createdAtExact) {
    return a.createdAtExact < b.createdAtExact ? 1 : -1
  }
  return compareIdDesc(a.id, b.id)
}

function compareMessageDesc(
  a: { id: string; createdAt: Date },
  b: { id: string; createdAt: Date },
): number {
  const timeDiff = b.createdAt.getTime() - a.createdAt.getTime()
  if (timeDiff !== 0) {
    return timeDiff
  }
  return compareIdDesc(a.id, b.id)
}

const messageRefKey = (ref: MessageRef): string =>
  `${ref.id}|${ref.createdAt.getTime()}`

/**
 * The identity of a message an attachment is written to. `(id, createdAt)`
 * alone can name two messages (a duplicate pair written before the history
 * importer checked for it), so the conversation is part of the key.
 */
const attachmentParentKey = (parent: AttachmentParent): string =>
  `${messageRefKey(parent)}|${parent.conversationId}`

const parentOf = (input: BulkCreateAttachmentInput): AttachmentParent => ({
  id: input.messageId,
  createdAt: input.messageCreatedAt,
  workspaceId: input.workspaceId,
  conversationId: input.conversationId,
})

/**
 * How far a queued ref's `createdAt` may differ from the stored row's (clock
 * skew, a millisecond-truncated copy of a microsecond value). It only widens the
 * time bound; a row is matched by id.
 */
const MESSAGE_REF_MARGIN_MS = 60_000

const messageRefBounds = (refs: MessageRef[]): { from: Date; until: Date } => {
  const times = refs.map((ref) => ref.createdAt.getTime())
  return {
    from: new Date(Math.min(...times) - MESSAGE_REF_MARGIN_MS),
    until: new Date(Math.max(...times) + MESSAGE_REF_MARGIN_MS),
  }
}

const attachmentKey = (attachment: {
  messageId: string
  messageCreatedAt: Date
}): string =>
  messageRefKey({
    id: attachment.messageId,
    createdAt: attachment.messageCreatedAt,
  })

/** An attachment is never older than its message, which is what the read bound relies on. */
const attachmentCreatedAt = (
  requested: Date | undefined,
  insertedAt: Date,
  messageCreatedAt: Date,
): Date =>
  new Date(
    Math.max((requested ?? insertedAt).getTime(), messageCreatedAt.getTime()),
  )

/** The row written for an attachment: scope and timestamp come from its parent message. */
const toAttachmentRow = (
  input: BulkCreateAttachmentInput,
  parent: AttachmentParent,
  insertedAt: Date,
): typeof attachmentModel.$inferInsert => ({
  id: input.id,
  // Stamped here, never by `defaultNow()`: the database's microseconds cannot
  // round-trip through a JS Date, and every later update matches on (id, createdAt).
  createdAt: attachmentCreatedAt(input.createdAt, insertedAt, parent.createdAt),
  workspaceId: parent.workspaceId,
  conversationId: parent.conversationId,
  fileType: input.fileType as (typeof attachmentModel.$inferInsert)["fileType"],
  messageId: input.messageId,
  messageCreatedAt: input.messageCreatedAt,
  sourceId: input.sourceId,
  mimeType: input.mimeType,
  width: input.width,
  height: input.height,
  size: input.size,
  thumbnailPath: input.thumbnailPath,
  originPath: input.originPath,
  name: input.name,
  keepOriginal: input.keepOriginal,
})

/**
 * The query `findManyByRefs` runs on one shard, built in one place so a test can
 * EXPLAIN exactly this SQL. A row is matched by id within the conversation and
 * contact inbox, never by an exact `createdAt`; the bounds [oldest ref - 60 s,
 * newest ref + 60 s) are only what lets the planner exclude every other chunk.
 * The id list is ONE array parameter, not one bind per id.
 */
export const buildMessagesByRefsQuery = (
  client: MessageShardDatabaseClient,
  params: FindManyByRefsParams,
) => {
  const { from, until } = messageRefBounds(params.refs)
  return client
    .select({
      id: messageModel.id,
      text: messageModel.text,
      createdAt: messageModel.createdAt,
      workspaceId: messageModel.workspaceId,
      conversationId: messageModel.conversationId,
    })
    .from(messageModel)
    .where(
      and(
        eq(messageModel.workspaceId, params.workspaceId),
        eq(messageModel.conversationId, params.conversationId),
        eq(messageModel.contactInboxId, params.contactInboxId),
        sql`${messageModel.id} = ANY(${sql.param(params.refs.map((ref) => ref.id))}::bigint[])`,
        gte(messageModel.createdAt, from),
        lt(messageModel.createdAt, until),
      ),
    )
}

const textChange = {
  sourceChanged: sql<boolean>`(${wasIntelligenceSource}) AND old.text IS DISTINCT FROM new.text`,
}

export class ShardedMessageRepository implements IMessageRepository {
  private readonly shardManager: MessageShardConnectionManager
  private readonly distributedLock: DistributedLock

  private static readonly LOCK_TIMEOUT_SECONDS = 30

  constructor(
    shardManager: MessageShardConnectionManager,
    distributedLock?: DistributedLock,
  ) {
    this.shardManager = shardManager
    this.distributedLock = distributedLock ?? redisDistributedLock
  }

  private buildLockKey(conversationId: string, sourceId: string): string {
    return `msg:upsert:${conversationId}:${sourceId}`
  }

  async invalidateShardRangeCache(): Promise<void> {
    await invalidateCacheByTags([SHARD_RANGE_CACHE_TAG])
  }

  /**
   * Every registered time range overlapping the window, one entry per range: a
   * physical shard registered for several ranges appears several times.
   */
  private async getRangesForWindow(
    start: Date,
    end: Date,
  ): Promise<MessageShardTimeRangeInfo[]> {
    const bucketStart = startOfHour(start)
    const bucketEnd = endOfHour(end)
    const key = `${SHARD_RANGE_CACHE_TAG}:${bucketStart.getTime()}:${bucketEnd.getTime()}`

    const cached = await withCache(
      key,
      () => this.shardManager.getShardsForTimeRange(bucketStart, bucketEnd),
      {
        ttl: SHARD_RANGE_CACHE_TTL_S,
        tags: [SHARD_RANGE_CACHE_TAG],
      },
    )

    return rehydrateTimeRangeDates(cached)
  }

  private async getShardsForRange(
    start: Date,
    end: Date,
  ): Promise<MessageShardTimeRangeInfo[]> {
    return dedupeShardsByPhysicalId(await this.getRangesForWindow(start, end))
  }

  /**
   * Union the workspace's write shard into a time-range shard set.
   *
   * Writes route by workspace hash and preserve each message's original
   * createdAt, so back-dated (historical-import) rows live in the active write
   * shard even though its registered time-range starts at activation. A purely
   * time-based read can exclude that shard when the query window predates
   * activation, hiding rows that physically exist. Appending the write shard
   * (deduped by shard id) guarantees it is always queried. It is appended last
   * so it sorts as the newest shard once the caller reverses to descending.
   */
  private mergeWriteShard(
    timeRangeShards: MessageShardTimeRangeInfo[],
    writeShard: MessageShardTimeRangeInfo | null,
  ): MessageShardTimeRangeInfo[] {
    if (!writeShard) {
      return timeRangeShards
    }
    const alreadyIncluded = timeRangeShards.some(
      (s) => s.shard.id === writeShard.shard.id,
    )
    if (alreadyIncluded) {
      return timeRangeShards
    }
    return [...timeRangeShards, writeShard]
  }

  private async getConversationReadShards(
    sinceTime: Date,
    workspaceId?: string,
  ): Promise<MessageShardTimeRangeInfo[]> {
    const timeRangeShards = await this.getShardsForRange(sinceTime, new Date())
    const writeShard = workspaceId
      ? await this.shardManager.getWriteShardInfo(workspaceId)
      : null
    return this.mergeWriteShard(timeRangeShards, writeShard)
  }

  /**
   * The shards a batched last-message read touches, each with the lookups it
   * serves. The shard set is read once for the oldest `sinceTime`; a lookup
   * then keeps exactly the shards `getConversationReadShards` would have chosen
   * for its own `sinceTime`: the workspace's write shard, and every physical
   * shard with a range that did not end before the hour its window starts in.
   */
  private async planLastMessageReads(
    lookups: LastMessageLookup[],
    workspaceId: string,
  ): Promise<
    { lookups: LastMessageLookup[]; shard: MessageShardTimeRangeInfo }[]
  > {
    const oldest = new Date(
      Math.min(...lookups.map((lookup) => lookup.sinceTime.getTime())),
    )
    // Membership is decided per physical shard over ALL its ranges (a shard may
    // be registered for several), as the single read does before it dedupes.
    const ranges = await this.getRangesForWindow(oldest, new Date())
    const rangesByShard = Map.groupBy(ranges, (range) => range.shard.id)
    const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)
    const writePhysicalId = writeShard?.shard.id
    return this.mergeWriteShard(dedupeShardsByPhysicalId(ranges), writeShard)
      .map((shard) => {
        const shardRanges = rangesByShard.get(shard.shard.id) ?? []
        return {
          shard,
          lookups: lookups.filter(
            (lookup) =>
              shard.shard.id === writePhysicalId ||
              shardRanges.some(
                (range) =>
                  range.endTime === null ||
                  range.endTime.getTime() >=
                    startOfHour(lookup.sinceTime).getTime(),
              ),
          ),
        }
      })
      .filter((read) => read.lookups.length > 0)
  }

  private executeWithLock<T>(
    lockKey: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    return this.distributedLock.runExclusive({
      key: lockKey,
      timeoutInSeconds: ShardedMessageRepository.LOCK_TIMEOUT_SECONDS,
      fn,
    })
  }

  private toStorageError(action: string, error: unknown): Error {
    if (isMessageStorageError(error)) {
      return error
    }
    return new MessageShardUnavailableError(
      `Message shard operation failed: ${action}`,
      { cause: error },
    )
  }

  /**
   * Runs `run` on every readable shard (primary, in parallel, each with its own
   * retry). A shard that cannot be reached or queried fails the whole call as a
   * storage error: callers need "not found" to mean "on no shard".
   */
  private async onReadableShards<T>(
    action: string,
    workspaceId: string,
    run: (client: MessageShardDatabaseClient) => Promise<T>,
  ): Promise<T[]> {
    try {
      const readable = this.readableOrThrow(
        action,
        await this.discoverWorkspaceShards(workspaceId),
      )
      return await Promise.all(
        readable.map(({ client }) => withShardRetry(() => run(client))),
      )
    } catch (error) {
      throw this.toStorageError(action, error)
    }
  }

  async findManyForIntelligence(workspaceId: string, refs: MessageRef[]) {
    if (!refs.length) {
      return []
    }
    const match = or(
      ...refs.map((ref) =>
        and(
          eq(messageModel.id, ref.id),
          matchesCreatedAt(messageModel.createdAt, ref.createdAt),
        ),
      ),
    )
    const pages = await this.onReadableShards(
      "intelligence-sources",
      workspaceId,
      async (client) =>
        await client
          .select({
            id: messageModel.id,
            conversationId: messageModel.conversationId,
            createdAt: messageModel.createdAt,
            senderType: messageModel.senderType,
            messageType: messageModel.messageType,
            type: messageModel.type,
            text: messageModel.text,
            deletedAt: messageModel.deletedAt,
            sendError: messageModel.sendError,
          })
          .from(messageModel)
          .where(and(eq(messageModel.workspaceId, workspaceId), match)),
    )
    if (!pages.length) {
      throw new MessageShardUnavailableError("No readable message shards")
    }
    return pages.flat()
  }

  private groupAttachmentsByMessage(
    attachments: AttachmentModel[],
  ): Record<string, AttachmentModel[]> {
    return attachments.reduce(
      (acc, attachment) => {
        const key = attachmentKey(attachment)
        if (!acc[key]) {
          acc[key] = []
        }
        acc[key].push(attachment)
        return acc
      },
      {} as Record<string, AttachmentModel[]>,
    )
  }

  /** Attachments of the given messages, keyed by `messageRefKey` of the message. */
  private async fetchAndGroupAttachments(
    shardClient: MessageShardDatabaseClient,
    messages: AttachmentParent[],
  ): Promise<Record<string, AttachmentModel[]>> {
    const attachments = await this.queryAttachmentsForMessages(
      shardClient,
      messages,
    )
    return this.groupAttachmentsByMessage(attachments)
  }

  private async withAttachmentFileTypes(
    shardClient: MessageShardDatabaseClient,
    messages: (AttachmentParent & Pick<MessageModel, "text">)[],
  ): Promise<MessageTextWithFileTypes[]> {
    const attachmentsByMessage = await this.fetchAndGroupAttachments(
      shardClient,
      messages,
    )
    return messages.map((message) => ({
      id: message.id,
      text: message.text,
      createdAt: message.createdAt,
      attachmentFileTypes: (
        attachmentsByMessage[messageRefKey(message)] ?? []
      ).map((attachment) => attachment.fileType),
    }))
  }

  private mapMessagesToWithAttachments<M extends MessageModel>(
    messages: M[],
    attachmentsByMessage: Record<string, AttachmentModel[]>,
  ): Array<M & { attachments: AttachmentModel[] }> {
    return messages.map((message) => ({
      ...message,
      attachments: attachmentsByMessage[messageRefKey(message)] ?? [],
    }))
  }

  private mapMessagesToWithAttachmentCounts(
    messages: MessageModel[],
    attachmentCountByMessage: Record<string, number>,
  ): MessageWithAttachments[] {
    return messages.map(
      (message) =>
        ({
          ...message,
          attachmentCount:
            attachmentCountByMessage[messageRefKey(message)] ?? 0,
          attachments: [],
        }) as MessageWithAttachments,
    )
  }

  private async queryAttachmentsForMessages(
    db: MessageShardDatabaseClient,
    messages: AttachmentParent[],
  ): Promise<AttachmentModel[]> {
    if (messages.length === 0) {
      return []
    }
    const attachments = await db
      .select()
      .from(attachmentModel)
      .where(attachmentsOfMessagesWhere(messages))
    return attachments as AttachmentModel[]
  }

  /** Attachment counts keyed by `messageRefKey` of the message. */
  private async fetchAttachmentCounts(
    shardClient: MessageShardDatabaseClient,
    messages: AttachmentParent[],
  ): Promise<Record<string, number>> {
    const rows = await this.queryAttachmentCountsForMessages(
      shardClient,
      messages,
    )
    // Two stored microsecond values of one millisecond are one key: sum them.
    const counts: Record<string, number> = {}
    for (const row of rows) {
      const key = attachmentKey(row)
      counts[key] = (counts[key] ?? 0) + Number(row.count)
    }
    return counts
  }

  private async queryAttachmentCountsForMessages(
    db: MessageShardDatabaseClient,
    messages: AttachmentParent[],
  ): Promise<{ messageId: string; messageCreatedAt: Date; count: number }[]> {
    if (messages.length === 0) {
      return []
    }
    return await db
      .select({
        messageId: attachmentModel.messageId,
        messageCreatedAt: attachmentModel.messageCreatedAt,
        count: sql<number>`count(*)`.as("count"),
      })
      .from(attachmentModel)
      .where(attachmentsOfMessagesWhere(messages))
      .groupBy(attachmentModel.messageId, attachmentModel.messageCreatedAt)
  }

  create(message: CreateMessageInput): Promise<MessageModel> {
    return withPrimaryKeyCollisionRecovery(message, async (input) => {
      const db = await this.shardManager.getShardForWrite(input.workspaceId)
      const [result] = await db
        .insert(messageModel)
        .values(input as typeof messageModel.$inferInsert)
        .returning()
      return result as MessageModel
    })
  }

  /**
   * Idempotent insert used by the create-or-update paths. Mirrors {@link create}
   * but tolerates a concurrent/duplicate write: the Messenger echo webhook (and
   * its retries) can deliver the same message twice, and the dedup unique index
   * `Message_source_dedup_idx` (contactInboxId, sourceId, createdAt) would
   * otherwise make the second INSERT throw. On conflict this returns `null`
   * instead of throwing so the caller can re-fetch the existing row.
   */
  private insertIgnoringConflict(
    message: CreateMessageInput,
  ): Promise<MessageModel | null> {
    return withPrimaryKeyCollisionRecovery(message, async (input) => {
      const db = await this.shardManager.getShardForWrite(input.workspaceId)
      const [result] = await db
        .insert(messageModel)
        .values(input as typeof messageModel.$inferInsert)
        .onConflictDoNothing({
          target: [
            messageModel.contactInboxId,
            messageModel.sourceId,
            messageModel.createdAt,
          ],
        })
        .returning()
      return (result as MessageModel) ?? null
    })
  }

  /**
   * Log a message-save failure with the underlying Postgres cause surfaced.
   * Drizzle wraps the driver error ("Failed query: insert into Message ...") and
   * hides the real reason in `error.cause`; extracting `code`/`constraint`/
   * `detail` here distinguishes a unique-violation (23505, handled by the dedup
   * safety net) from a TimescaleDB decompression failure (needs a config fix).
   */
  private logSaveFailure(
    action: string,
    message: CreateMessageInput,
    error: unknown,
  ): void {
    const rawCause =
      error instanceof Error && error.cause instanceof Error
        ? (error.cause as Error & {
            code?: unknown
            constraint?: unknown
            detail?: unknown
            table?: unknown
          })
        : undefined
    const cause = rawCause
      ? {
          message: rawCause.message,
          code: rawCause.code,
          constraint: rawCause.constraint,
          detail: rawCause.detail,
          table: rawCause.table,
        }
      : undefined
    logger.error(
      {
        err: error,
        cause,
        action,
        conversationId: message.conversationId,
        sourceId: message.sourceId,
        workspaceId: message.workspaceId,
      },
      `Failed to save incoming message via ${action}`,
    )
  }

  /**
   * Read the row a dedup conflict proved exists directly from the write shard
   * (primary). findBySourceId reads replicas, which can still lag right after a
   * concurrent insert; the write shard is authoritative. Scoped to the same
   * (contactInboxId, sourceId, createdAt) the unique index rejected — createdAt
   * is always set on the conflict path (a conflict on that key requires it).
   */
  private async findOnWriteShardBySource(
    message: CreateMessageInput,
  ): Promise<MessageModel | null> {
    if (!(message.sourceId && message.createdAt)) {
      return null
    }
    const db = await this.shardManager.getShardForWrite(message.workspaceId)
    const [row] = await db
      .select()
      .from(messageModel)
      .where(
        and(
          eq(messageModel.contactInboxId, message.contactInboxId),
          eq(messageModel.sourceId, message.sourceId),
          matchesCreatedAt(messageModel.createdAt, message.createdAt),
        ),
      )
      .limit(1)
    return (row as MessageModel) ?? null
  }

  async bulkCreate(
    messages: CreateMessageInput[],
  ): Promise<{ id: string; sourceId: string | null }[]> {
    if (messages.length === 0) {
      return []
    }

    const workspaceId = messages[0].workspaceId
    if (messages.some((m) => m.workspaceId !== workspaceId)) {
      throw new Error(
        "bulkCreate: all messages must belong to the same workspace",
      )
    }

    // The ConversationMessageFloor trigger takes a row lock per conversation in
    // row order, so every writer sends its rows in the same order or two
    // overlapping bulks deadlock.
    const ordered = messages.map(withCreatedAt).sort(compareFloorLockOrder)

    const CHUNK_SIZE = 1000
    const inserted: { id: string; sourceId: string | null }[] = []

    for (let i = 0; i < ordered.length; i += CHUNK_SIZE) {
      const chunk = ordered.slice(i, i + CHUNK_SIZE)
      // Each chunk is its own statement and commits on its own, so it is retried
      // on its own: a chunk that already committed must never run again.
      const rows = await withShardRetry(async () => {
        const shardDb = await this.shardManager.getShardForWrite(workspaceId)
        return await shardDb
          .insert(messageModel)
          .values(chunk as (typeof messageModel.$inferInsert)[])
          .onConflictDoNothing({
            target: [
              messageModel.contactInboxId,
              messageModel.sourceId,
              messageModel.createdAt,
            ],
          })
          .returning({
            id: messageModel.id,
            sourceId: messageModel.sourceId,
          })
      })
      for (const row of rows) {
        inserted.push({ id: row.id, sourceId: row.sourceId })
      }
    }

    return inserted
  }

  updateContentAttributes(
    messageId: string,
    workspaceId: string,
    contentAttributes: Record<string, unknown>,
    createdAt: Date,
  ): Promise<{ id: string } | null> {
    return this.updateAcrossShards(
      messageId,
      workspaceId,
      { contentAttributes },
      "updateContentAttributes",
      createdAt,
    )
  }

  markPhoneCounted(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<boolean> {
    return this.setCountedMark({
      createdAt,
      key: "phoneCounted",
      messageId,
      workspaceId,
    })
  }

  markCommentCounted(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<boolean> {
    return this.setCountedMark({
      createdAt,
      key: "commentCounted",
      messageId,
      workspaceId,
    })
  }

  /**
   * Sets a "counted" mark (`phoneCounted`, `commentCounted`) where it is not
   * set yet, on every shard that may hold the message. Unlike
   * `updateAcrossShards` it lets a shard failure propagate, so the caller can
   * tell "already counted" from "could not write".
   */
  private async setCountedMark(input: {
    createdAt: Date
    key: "commentCounted" | "phoneCounted"
    messageId: string
    workspaceId: string
  }): Promise<boolean> {
    const { createdAt, key, messageId, workspaceId } = input
    const patch = sql`COALESCE(${messageModel.attributes}, '{}'::jsonb) || ${JSON.stringify({ [key]: true })}::jsonb`
    let shards: MessageShardTimeRangeInfo[]
    try {
      const timeRangeShards = await this.getShardsForRange(createdAt, createdAt)
      const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)
      shards = this.mergeWriteShard(timeRangeShards, writeShard)
    } catch (error) {
      throw this.toStorageError(`select shards for the ${key} mark`, error)
    }
    if (shards.length === 0) {
      throw new MessageShardUnavailableError(
        `No message shards are available for the ${key} mark`,
      )
    }

    const markIsSet = sql`COALESCE(${messageModel.attributes}->>${key}, 'false') = 'true'`
    const perShard = await Promise.all(
      shards.map(async (shardInfo) => {
        try {
          const client = await this.shardManager.getShardClient(shardInfo.shard)
          return await client
            .update(messageModel)
            .set({ attributes: patch })
            .where(
              and(
                eq(messageModel.id, messageId),
                eq(messageModel.workspaceId, workspaceId),
                matchesCreatedAt(messageModel.createdAt, createdAt),
                sql`NOT (${markIsSet})`,
              ),
            )
            .returning({ id: messageModel.id })
        } catch (error) {
          throw this.toStorageError(`write the ${key} mark`, error)
        }
      }),
    )
    return perShard.flat().length > 0
  }

  claimQuotaMarker(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
    key: MessageQuotaMarkerKey,
  ): Promise<boolean> {
    return this.writeQuotaMarker({
      createdAt,
      key,
      messageId,
      mode: "claim",
      workspaceId,
    })
  }

  async releaseQuotaMarker(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
    key: MessageQuotaMarkerKey,
  ): Promise<void> {
    await this.writeQuotaMarker({
      createdAt,
      key,
      messageId,
      mode: "release",
      workspaceId,
    })
  }

  /**
   * Sets (`claim`, only where the key is not set) or removes (`release`, only
   * where it is set) a message-quota marker on every shard that may hold the
   * message. Like the phone-count mark it lets a shard failure propagate, so a
   * caller never takes "could not write" for "already charged".
   */
  private async writeQuotaMarker(input: {
    createdAt: Date
    key: MessageQuotaMarkerKey
    messageId: string
    mode: "claim" | "release"
    workspaceId: string
  }): Promise<boolean> {
    const { createdAt, key, messageId, mode, workspaceId } = input
    const isClaim = mode === "claim"
    const patch = isClaim
      ? sql`COALESCE(${messageModel.attributes}, '{}'::jsonb) || jsonb_build_object(${key}::text, true)`
      : sql`COALESCE(${messageModel.attributes}, '{}'::jsonb) - ${key}::text`
    let shards: MessageShardTimeRangeInfo[]
    try {
      const timeRangeShards = await this.getShardsForRange(createdAt, createdAt)
      const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)
      shards = this.mergeWriteShard(timeRangeShards, writeShard)
    } catch (error) {
      throw this.toStorageError("select shards for the quota marker", error)
    }
    if (shards.length === 0) {
      throw new MessageShardUnavailableError(
        "No message shards are available for the quota marker",
      )
    }

    const markIsSet = sql`COALESCE(${messageModel.attributes}->>${key}::text, 'false') = 'true'`
    const stateGuard = isClaim ? sql`NOT (${markIsSet})` : markIsSet
    const perShard = await Promise.all(
      shards.map(async (shardInfo) => {
        try {
          const client = await this.shardManager.getShardClient(shardInfo.shard)
          return await client
            .update(messageModel)
            .set({ attributes: patch })
            .where(
              and(
                eq(messageModel.id, messageId),
                eq(messageModel.workspaceId, workspaceId),
                matchesCreatedAt(messageModel.createdAt, createdAt),
                stateGuard,
              ),
            )
            .returning({ id: messageModel.id })
        } catch (error) {
          throw this.toStorageError("write the quota marker", error)
        }
      }),
    )
    return perShard.flat().length > 0
  }

  updateMessageAttributes(
    messageId: string,
    workspaceId: string,
    attributes: { liked: boolean; hidden: boolean; phoneCounted?: boolean },
    createdAt: Date,
  ): Promise<{ id: string } | null> {
    return this.updateAcrossShards(
      messageId,
      workspaceId,
      { attributes },
      "updateMessageAttributes",
      createdAt,
    )
  }

  updateMessageText(
    messageId: string,
    workspaceId: string,
    newText: string,
    createdAt: Date,
  ): Promise<{ conversationId: string; id: string } | null> {
    return this.updateAcrossShards(
      messageId,
      workspaceId,
      { text: newText },
      "updateMessageText",
      createdAt,
    )
  }

  async updateTextBySourceId(
    sourceId: string,
    workspaceId: string,
    newText: string,
  ): Promise<{ conversationId: string; id: string } | null> {
    return await this.patchBySourceId(
      sourceId,
      workspaceId,
      { text: newText },
      "updateTextBySourceId",
    )
  }

  async updateContentBySourceId(
    sourceId: string,
    workspaceId: string,
    patch: {
      text?: string | null
      contentAttributes?: Record<string, unknown> | null
    },
  ): Promise<{ id: string } | null> {
    return await this.patchBySourceId(
      sourceId,
      workspaceId,
      patch,
      "updateContentBySourceId",
    )
  }

  private async patchBySourceId(
    sourceId: string,
    workspaceId: string,
    patch: Partial<typeof messageModel.$inferInsert>,
    caller: string,
  ): Promise<{ conversationId: string; id: string } | null> {
    // sourceId-based update: scan shards from the last 90 days (same window
    // used by findBySourceId for parent-comment lookups).
    const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
    const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)
    const timeShards = await this.getShardsForRange(since, new Date())
    const shards = this.mergeWriteShard(timeShards, writeShard)

    for (const shardInfo of shards) {
      try {
        const client = await this.shardManager.getShardClient(shardInfo.shard)
        const [row] = await client
          .update(messageModel)
          .set(patch)
          .where(
            and(
              eq(messageModel.sourceId, sourceId),
              eq(messageModel.workspaceId, workspaceId),
            ),
          )
          .returning({
            ...(caller === "updateTextBySourceId" ? textChange : {}),
            conversationId: messageModel.conversationId,
            id: messageModel.id,
          })
        if (row) {
          return row
        }
      } catch (error) {
        logger.warn(
          { err: error, shardId: shardInfo.shard.id, caller },
          "Shard update failed in patchBySourceId",
        )
      }
    }
    return null
  }

  async mergeContentAttributesBySourceId(
    sourceId: string,
    workspaceId: string,
    overlay: Record<string, unknown>,
  ): Promise<{
    id: string
    contentAttributes: Record<string, unknown> | null
  } | null> {
    // Same sourceId-based shard scan as `patchBySourceId` (90-day lookback
    // plus the write shard). A single `jsonb ||` UPDATE — never a
    // read-modify-write — so two independent writers racing on disjoint
    // keys (e.g. `hasRecording` vs `hasTranscript`) can never clobber each
    // other's flag.
    const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
    const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)
    const timeShards = await this.getShardsForRange(since, new Date())
    const shards = this.mergeWriteShard(timeShards, writeShard)

    for (const shardInfo of shards) {
      try {
        const client = await this.shardManager.getShardClient(shardInfo.shard)
        const [row] = await client
          .update(messageModel)
          .set({
            contentAttributes: sql`COALESCE(${messageModel.contentAttributes}, '{}'::jsonb) || ${JSON.stringify(overlay)}::jsonb`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(messageModel.sourceId, sourceId),
              eq(messageModel.workspaceId, workspaceId),
            ),
          )
          .returning({
            id: messageModel.id,
            contentAttributes: messageModel.contentAttributes,
          })
        if (row) {
          return row as {
            id: string
            contentAttributes: Record<string, unknown> | null
          }
        }
      } catch (error) {
        logger.warn(
          { err: error, shardId: shardInfo.shard.id },
          "Shard update failed in mergeContentAttributesBySourceId",
        )
      }
    }
    return null
  }

  claimContentAttributes(params: {
    messageId: string
    workspaceId: string
    createdAt: Date
    guardKey: string
    overlay: Record<string, unknown>
  }): Promise<{ id: string } | null> {
    const { messageId, workspaceId, createdAt, guardKey, overlay } = params
    // `-> key IS NULL` rather than the `?` operator: also true when the
    // column itself is NULL, and no driver can mistake it for a placeholder.
    return this.updateAcrossShards(
      messageId,
      workspaceId,
      {
        contentAttributes: sql`COALESCE(${messageModel.contentAttributes}, '{}'::jsonb) || ${JSON.stringify(overlay)}::jsonb`,
        updatedAt: new Date(),
      },
      "claimContentAttributes",
      createdAt,
      sql`${messageModel.contentAttributes} -> ${guardKey} IS NULL`,
    )
  }

  // Targets the 1-2 shards covering the message's createdAt plus the write
  // shard (for back-dated imports). When createdAt is unknown it is resolved
  // first via a lightweight SELECT, avoiding a full shard scan.
  private async updateAcrossShards(
    messageId: string,
    workspaceId: string,
    // A column may be set to a SQL expression (e.g. a `jsonb ||` merge).
    patch: {
      [K in keyof typeof messageModel.$inferInsert]?:
        | (typeof messageModel.$inferInsert)[K]
        | SQL
    },
    caller: string,
    createdAt: Date,
    extraWhere?: SQL,
  ): Promise<{ conversationId: string; id: string } | null> {
    const timeRangeShards = await this.getShardsForRange(createdAt, createdAt)
    const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)
    const shards = this.mergeWriteShard(timeRangeShards, writeShard)
    if (shards.length === 0) {
      return null
    }

    const perShard = await Promise.all(
      shards.map(async (shardInfo) => {
        try {
          const client = await this.shardManager.getShardClient(shardInfo.shard)
          return await client
            .update(messageModel)
            .set(patch)
            .where(
              and(
                eq(messageModel.id, messageId),
                eq(messageModel.workspaceId, workspaceId),
                matchesCreatedAt(messageModel.createdAt, createdAt),
                extraWhere,
              ),
            )
            .returning({
              ...(typeof patch.text === "string" ? textChange : {}),
              conversationId: messageModel.conversationId,
              id: messageModel.id,
            })
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            `Shard update failed in ${caller}`,
          )
          return []
        }
      }),
    )

    return perShard.flat()[0] ?? null
  }

  /**
   * Removes the attachments of one message from whichever shard holds them.
   * A shard error propagates: swallowing it would leave the old attachments
   * beside the replacements.
   */
  async deleteAttachmentsByMessageId(parent: AttachmentParent): Promise<void> {
    await this.onReadableShards(
      "delete attachments of a message",
      parent.workspaceId,
      (client) =>
        client
          .delete(attachmentModel)
          .where(attachmentsOfMessagesWhere([parent])),
    )
  }

  claimForResend(params: {
    id: string
    workspaceId: string
    createdAt: Date
  }): Promise<{ id: string } | null> {
    return this.updateAcrossShards(
      params.id,
      params.workspaceId,
      { sendError: null },
      "claimForResend",
      params.createdAt,
      sql`${messageModel.sendError} IS NOT NULL AND ${messageModel.sourceId} IS NULL AND ${messageModel.deletedAt} IS NULL`,
    )
  }

  updateSendError(
    id: string,
    sendError: string | null,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ id: string } | null> {
    return this.updateAcrossShards(
      id,
      workspaceId,
      { sendError },
      "updateSendError",
      createdAt,
    )
  }

  updateSourceId(
    id: string,
    sourceId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ id: string } | null> {
    return this.updateAcrossShards(
      id,
      workspaceId,
      { sourceId },
      "updateSourceId",
      createdAt,
    )
  }

  updateSourceIdAndEmail(
    id: string,
    sourceId: string,
    email: Record<string, unknown>,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ id: string } | null> {
    return this.updateAcrossShards(
      id,
      workspaceId,
      {
        sourceId,
        contentAttributes: sql`COALESCE(${messageModel.contentAttributes}, '{}'::jsonb) || ${JSON.stringify({ email })}::jsonb`,
      },
      "updateSourceIdAndEmail",
      createdAt,
    )
  }

  async deleteBySourceId(
    sourceId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ conversationId: string; id: string }[]> {
    const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)

    // Step 1: find parent DB id — search in createdAt shard + write shard first.
    const parentTimeShards = await this.getShardsForRange(
      createdAt,
      endOfHour(createdAt),
    )
    const parentShards = this.mergeWriteShard(parentTimeShards, writeShard)

    let parentDbId: string | null = null
    // The caller's `createdAt` is only ever a hint (e.g. "now", for a
    // webhook-driven unsend/delete with no known original timestamp) — once
    // the row is actually found, its real createdAt replaces it below so
    // Step 2 searches the shard(s) the row truly lives in.
    let realCreatedAt: Date = createdAt
    const triedShardIds = new Set<string>()
    for (const shardInfo of parentShards) {
      triedShardIds.add(shardInfo.shard.id)
      try {
        const client = await this.shardManager.getShardClient(shardInfo.shard)
        const [parent] = await client
          .select({ id: messageModel.id, createdAt: messageModel.createdAt })
          .from(messageModel)
          .where(
            and(
              eq(messageModel.workspaceId, workspaceId),
              eq(messageModel.sourceId, sourceId),
            ),
          )
          .limit(1)
        if (parent) {
          parentDbId = parent.id
          realCreatedAt = parent.createdAt
          break
        }
      } catch (error) {
        logger.warn(
          { err: error, shardId: shardInfo.shard.id },
          "Shard query failed while looking up parent in deleteBySourceId",
        )
      }
    }

    // The narrow, createdAt-hinted search above misses a row whenever the
    // hint doesn't match the row's real creation time closely enough (e.g. a
    // webhook-driven unsend/delete for a message created hours or days ago).
    // Before giving up, fall back to every shard that has ever existed —
    // `getShardsForRange` is cached, so this only costs extra work on the
    // miss path, never on the already-correct-createdAt path.
    if (!parentDbId) {
      const allTimeShards = await this.getShardsForRange(
        new Date(0),
        new Date(),
      )
      const fallbackShards = this.mergeWriteShard(
        allTimeShards,
        writeShard,
      ).filter((shardInfo) => !triedShardIds.has(shardInfo.shard.id))

      for (const shardInfo of fallbackShards) {
        try {
          const client = await this.shardManager.getShardClient(shardInfo.shard)
          const [parent] = await client
            .select({ id: messageModel.id, createdAt: messageModel.createdAt })
            .from(messageModel)
            .where(
              and(
                eq(messageModel.workspaceId, workspaceId),
                eq(messageModel.sourceId, sourceId),
              ),
            )
            .limit(1)
          if (parent) {
            parentDbId = parent.id
            realCreatedAt = parent.createdAt
            break
          }
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed while looking up parent in deleteBySourceId (fallback scan)",
          )
        }
      }
    }

    // Step 2: soft-delete parent + children.
    // Parent lives in its (real) createdAt shard; children (replies) can be
    // in any shard from there onwards.
    const childTimeShards = await this.getShardsForRange(
      realCreatedAt,
      new Date(),
    )
    const shards = this.mergeWriteShard(childTimeShards, writeShard)

    if (shards.length === 0) {
      return []
    }

    const perShard = await Promise.all(
      shards.map(async (shardInfo) => {
        try {
          const client = await this.shardManager.getShardClient(shardInfo.shard)
          return await client
            .update(messageModel)
            .set({ deletedAt: new Date() })
            .where(
              and(
                eq(messageModel.workspaceId, workspaceId),
                or(
                  eq(messageModel.sourceId, sourceId),
                  parentDbId
                    ? eq(messageModel.parentId, parentDbId)
                    : undefined,
                ),
              ),
            )
            .returning({
              sourceChanged: wasIntelligenceSource,
              conversationId: messageModel.conversationId,
              id: messageModel.id,
            })
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard update failed in deleteBySourceId",
          )
          return []
        }
      }),
    )

    const deletedById = new Map<
      string,
      { conversationId: string; id: string }
    >()
    for (const rows of perShard) {
      for (const row of rows) {
        deletedById.set(row.id, row)
      }
    }
    return [...deletedById.values()]
  }

  async deleteById(
    id: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ id: string; conversationId: string }[]> {
    const shards = await this.getShardsForRange(createdAt, createdAt)
    if (shards.length === 0) {
      return []
    }

    for (const shardInfo of shards) {
      try {
        const client = await this.shardManager.getShardClient(shardInfo.shard)
        const rows = await client
          .update(messageModel)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(messageModel.workspaceId, workspaceId),
              eq(messageModel.id, id),
              matchesCreatedAt(messageModel.createdAt, createdAt),
            ),
          )
          .returning({
            conversationId: messageModel.conversationId,
            sourceChanged: wasIntelligenceSource,
            id: messageModel.id,
          })
        if (rows.length > 0) {
          return rows
        }
      } catch (error) {
        logger.warn(
          { err: error, shardId: shardInfo.shard.id },
          "Shard update failed in deleteById",
        )
      }
    }
    return []
  }

  async hardDeleteById(parent: AttachmentParent): Promise<{ id: string }[]> {
    const { id, workspaceId, createdAt, conversationId } = parent
    // Every readable shard is asked, and one that fails fails the call: the
    // caller tells the open tabs the message is gone, which is only true when
    // the delete really happened. Each shard removes the attachments and the
    // message in one transaction. The attachments go on every shard, even one
    // with no message row: an attachment can sit beside a message on another.
    const perShard = await this.onReadableShards(
      "hard delete a message",
      workspaceId,
      (client) =>
        client.transaction(async (tx) => {
          await tx
            .delete(attachmentModel)
            .where(attachmentsOfMessagesWhere([parent]))
          return await tx
            .delete(messageModel)
            .where(
              and(
                eq(messageModel.workspaceId, workspaceId),
                eq(messageModel.conversationId, conversationId),
                eq(messageModel.id, id),
                matchesCreatedAt(messageModel.createdAt, createdAt),
              ),
            )
            .returning({
              sourceChanged: wasIntelligenceSource,
              id: messageModel.id,
            })
        }),
    )
    return perShard.flat()
  }

  async listIncomingTextsByContactInbox({
    contactInboxId,
    conversationIds,
    limit,
    sinceTime,
    workspaceId,
  }: ListIncomingTextsByContactInboxParams): Promise<string[]> {
    const plan = await this.planScans(
      "listIncomingTextsByContactInbox",
      workspaceId,
      conversationIds,
      sinceTime,
    )
    const texts: string[] = []
    let cursor: PaginationCursor | undefined
    while (limit === undefined || texts.length < limit) {
      const pageSize =
        limit === undefined
          ? LIST_INCOMING_TEXTS_BATCH_SIZE
          : Math.min(LIST_INCOMING_TEXTS_BATCH_SIZE, limit - texts.length)
      const page = await this.readPage<ListedIncomingText>(
        "listIncomingTextsByContactInbox",
        { cursor, failurePolicy: "failClosed", limit: pageSize },
        plan,
        (client, request) =>
          buildIncomingTextWindowQuery(client, request, {
            contactInboxId,
            workspaceId,
          }),
      )
      texts.push(...page.entries.map(({ row }) => row.text))
      if (!page.nextCursor) {
        break
      }
      cursor = page.nextCursor
    }
    return texts
  }

  async findEarliestContactMessages({
    statementTimeout,
    workspaces,
  }: FindEarliestContactMessagesParams): Promise<EarliestContactMessage[]> {
    const action = "findEarliestContactMessages"
    const asked = workspaces.filter(
      ({ conversationIds }) => conversationIds.length > 0,
    )
    if (asked.length === 0) {
      return []
    }
    try {
      // The databases of the whole step (one registry read for every
      // workspace's write shard) and the floors of every pair on each of them
      // (one statement per database): the cost of the plan does not grow with
      // the number of workspaces. Every one of these statements runs under the
      // caller's timeout, and a database that cannot be read fails the call
      // (never "no customer message").
      const discovered =
        await this.shardManager.discoverReadableShardsForWorkspaces(
          asked.map(({ workspaceId }) => workspaceId),
          statementTimeout,
        )
      const plan = await planBatchConversationFloors({
        readable: discovered.readable,
        statementTimeout,
        workspaces: asked,
      })
      const [unavailable] = [...discovered.unavailable, ...plan.unavailable]
      if (unavailable) {
        throw unavailable.error
      }
      // The scans of each physical database, keyed by its client, in registry
      // order (oldest registered first).
      const scansByDatabase = Map.groupBy(plan.scans, ({ scan }) => scan.client)
      // The minimum per conversation as exact UTC microsecond text, which is
      // fixed-width and so sorts as text.
      const earliest = new Map<string, EarliestContactMessage>()
      // One database after the other: a backfill must not fan out over all of
      // them at once. The databases' time ranges overlap (historical imports
      // are stored where the workspace writes), so an older database never
      // proves that a newer one holds nothing earlier: every database is asked.
      for (const [client, scans] of scansByDatabase) {
        for (const statement of earliestContactGroups(scans)) {
          const query = earliestContactMessagesSql(statement)
          const result = await withShardRetry(() =>
            runWithStatementTimeout(client, statementTimeout, (executor) =>
              executor.execute<EarliestContactMessage>(query),
            ),
          )
          for (const row of result.rows) {
            const key = `${row.workspaceId}:${row.conversationId}`
            const known = earliest.get(key)
            if (!known || row.createdAtText < known.createdAtText) {
              earliest.set(key, row)
            }
          }
        }
      }
      return [...earliest.values()]
    } catch (error) {
      throw this.toStorageError(action, error)
    }
  }

  async hardDeleteAllByContactInbox({
    contactInboxId,
    conversationIds,
    workspaceId,
  }: HardDeleteAllByContactInboxParams): Promise<HardDeleteAllByContactInboxResult> {
    // Floors are never deleted here: a floor left behind is only lower than the
    // rows (harmless), while a floor removed under a conversation that another
    // contact inbox still has rows in would hide those rows from the next read.
    const scans = this.readableOrThrow(
      "hardDeleteAllByContactInbox",
      await this.planScans(
        "hardDeleteAllByContactInbox",
        workspaceId,
        conversationIds,
      ),
    )
    const results = await Promise.allSettled(
      scans.map((scan) =>
        eraseContactInboxFromShard(scan.client, scan, {
          contactInboxId,
          workspaceId,
        }),
      ),
    )

    const attachmentPaths = new Set<string>()
    const changed = new Set<string>()
    let firstError: unknown = null
    for (const result of results) {
      if (result.status === "fulfilled") {
        for (const id of result.value.changed) {
          changed.add(id)
        }
        for (const path of result.value.attachmentPaths) {
          attachmentPaths.add(path)
        }
        continue
      }
      if (firstError === null) {
        firstError = result.reason
      }
      logger.warn(
        { err: result.reason, contactInboxId },
        "Shard delete failed in hardDeleteAllByContactInbox",
      )
    }

    if (firstError) {
      throw this.toStorageError(
        "hard delete messages by contact inbox",
        firstError,
      )
    }

    return {
      attachmentPaths: [...attachmentPaths],
      changedConversationIds: [...changed],
    }
  }

  /**
   * Whether a message already carries an attachment of this type. Lets a
   * retryable pipeline re-run its attach step without producing a second
   * copy — `bulkCreateAttachments` mints a fresh id per call, so nothing
   * else stops a redelivery from duplicating the file.
   */
  async hasAttachmentOfType({
    fileType,
    ...parent
  }: AttachmentParent & {
    fileType: BulkCreateAttachmentInput["fileType"]
  }): Promise<boolean> {
    // The attachment sits on the shard of its message, which may not be the
    // workspace's write shard, so every readable shard is asked.
    const perShard = await this.onReadableShards(
      "check for an attachment of a type",
      parent.workspaceId,
      async (client) => {
        const rows = await client
          .select({ id: attachmentModel.id })
          .from(attachmentModel)
          .where(
            and(
              attachmentsOfMessagesWhere([parent]),
              eq(
                attachmentModel.fileType,
                fileType as (typeof attachmentModel.$inferInsert)["fileType"],
              ),
            ),
          )
          .limit(1)
        return rows.length > 0
      },
    )
    return perShard.some(Boolean)
  }

  /**
   * The shard that holds each parent message of a batch. An attachment is
   * written beside its message, not to the workspace's current write shard:
   * back-dated and relocated messages live elsewhere, and a read looks for an
   * attachment on the shard it found the message on. Probes every readable
   * shard (primary), one query per shard for the whole batch: the registered
   * time ranges and the write shard do not say where a message really is.
   * The time predicate is an OR of one one-millisecond range per ref, so a
   * batch whose messages are years apart still touches only their chunks (a
   * single min/max range would span every chunk in between). A parent found on
   * two shards belongs to the first.
   */
  private async locateAttachmentParents(
    workspaceId: string,
    refs: AttachmentParent[],
    readable: { client: MessageShardDatabaseClient }[],
  ): Promise<
    {
      client: MessageShardDatabaseClient
      parents: Map<string, AttachmentParent>
    }[]
  > {
    const refIds = [...new Set(refs.map((ref) => ref.id))]
    const refConversationIds = [
      ...new Set(refs.map((ref) => ref.conversationId)),
    ]
    const wantedKeys = new Set(refs.map(attachmentParentKey))

    const candidates = await Promise.all(
      readable.map(async ({ client }) => {
        const rows = await client
          .select({
            id: messageModel.id,
            createdAt: messageModel.createdAt,
            workspaceId: messageModel.workspaceId,
            conversationId: messageModel.conversationId,
          })
          .from(messageModel)
          .where(
            and(
              eq(messageModel.workspaceId, workspaceId),
              sql`${messageModel.id} = ANY(${sql.param(refIds)}::bigint[])`,
              sql`${messageModel.conversationId} = ANY(${sql.param(refConversationIds)}::bigint[])`,
              or(
                ...refs.map((ref) =>
                  matchesCreatedAt(messageModel.createdAt, ref.createdAt),
                ),
              ),
            ),
          )
        return { client, rows }
      }),
    )

    const claimedKeys = new Set<string>()
    return candidates
      .map(({ client, rows }) => {
        const parents = new Map<string, AttachmentParent>()
        for (const row of rows) {
          const key = attachmentParentKey(row)
          if (wantedKeys.has(key) && !claimedKeys.has(key)) {
            claimedKeys.add(key)
            parents.set(key, row)
          }
        }
        return { client, parents }
      })
      .filter((placement) => placement.parents.size > 0)
  }

  /**
   * Writes the attachments beside their parent messages. Attachments whose
   * parent exists on no shard are skipped and logged: no reader can show them,
   * and failing would lose the rest of a batch that a retry cannot rebuild.
   */
  async bulkCreateAttachments(
    attachments: BulkCreateAttachmentInput[],
  ): Promise<{ id: string }[]> {
    if (attachments.length === 0) {
      return []
    }
    const { workspaceId } = attachments[0]
    // One timestamp and one placement for the whole call: a retry of one
    // shard's insert must not re-stamp, nor touch another shard's rows.
    const insertedAt = new Date()
    const refs = [
      ...new Map(
        attachments.map((a) => {
          const parent = parentOf(a)
          return [attachmentParentKey(parent), parent] as const
        }),
      ).values(),
    ]
    let placements: Awaited<ReturnType<typeof this.locateAttachmentParents>>
    try {
      const readable = this.readableOrThrow(
        "locate parent messages of attachments",
        await this.discoverWorkspaceShards(workspaceId),
      )
      placements = await withShardRetry(() =>
        this.locateAttachmentParents(workspaceId, refs, readable),
      )
    } catch (error) {
      throw this.toStorageError("locate parent messages of attachments", error)
    }

    const placedKeys = new Set(
      placements.flatMap(({ parents }) => [...parents.keys()]),
    )
    const skipped = attachments.filter(
      (a) => !placedKeys.has(attachmentParentKey(parentOf(a))),
    )
    if (skipped.length > 0) {
      logger.warn(
        {
          workspaceId,
          skippedAttachmentCount: skipped.length,
          skippedMessageIds: [...new Set(skipped.map((a) => a.messageId))],
        },
        "bulkCreateAttachments: skipped attachments whose parent message was not found",
      )
    }

    const inserted = await Promise.all(
      placements.map(({ client, parents }) => {
        const rows = attachments.flatMap((a) => {
          const parent = parents.get(attachmentParentKey(parentOf(a)))
          return parent ? [toAttachmentRow(a, parent, insertedAt)] : []
        })
        return withShardRetry(() =>
          client
            .insert(attachmentModel)
            .values(rows)
            .returning({ id: attachmentModel.id }),
        )
      }),
    )
    return inserted.flat()
  }

  async createOrUpdate(
    message: CreateMessageInput,
  ): Promise<CreateMessageResult> {
    if (message.sourceId && message.conversationId && message.workspaceId) {
      const lockKey = this.buildLockKey(
        message.conversationId,
        message.sourceId,
      )

      const doCreateOrUpdate = async (): Promise<CreateMessageResult> => {
        const existing = await this.findBySourceId(
          message.sourceId as string,
          message.conversationId,
          message.workspaceId,
          getSafeSinceTime(message.createdAt, ECHO_DEDUP_LOOKBACK_MS),
        )
        if (existing) {
          return { message: existing, isNew: false }
        }

        // Only a genuine DB error (e.g. TimescaleDB decompression, connection
        // loss) should throw here; a dedup conflict is a normal, expected
        // outcome handled below — not an error.
        let created: MessageModel | null
        try {
          created = await this.insertIgnoringConflict(message)
        } catch (error) {
          this.logSaveFailure("createOrUpdate", message, error)
          throw error
        }
        if (created) {
          return { message: created, isNew: true }
        }

        // Conflict: the dedup index already holds this message (echo redelivery,
        // or read-replica lag on the guard read above). Idempotent no-op — log
        // at info and return the existing row instead of throwing. Try a replica
        // read first; if it still lags, read the write shard (primary), which is
        // guaranteed to see the row the conflict proved exists.
        const raced =
          (await this.findBySourceId(
            message.sourceId as string,
            message.conversationId,
            message.workspaceId,
            getSafeSinceTime(message.createdAt, ECHO_DEDUP_LOOKBACK_MS),
          )) ?? (await this.findOnWriteShardBySource(message))
        logger.info(
          {
            conversationId: message.conversationId,
            sourceId: message.sourceId,
            workspaceId: message.workspaceId,
          },
          "Duplicate message skipped (dedup conflict)",
        )
        if (raced) {
          return { message: raced, isNew: false }
        }
        // Unreachable in practice (the primary must see a committed conflicting
        // row). Non-throwing best-effort so the flow still advances in order.
        logger.warn(
          {
            conversationId: message.conversationId,
            sourceId: message.sourceId,
            workspaceId: message.workspaceId,
          },
          "Dedup conflict but row unreadable even on the write shard",
        )
        return { message: message as unknown as MessageModel, isNew: false }
      }

      return this.executeWithLock(lockKey, doCreateOrUpdate)
    }
    const created = await this.create(message)
    return { message: created, isNew: true }
  }

  createWithAttachments(
    message: CreateMessageInput,
    attachments: Omit<
      CreateAttachmentInput,
      "messageId" | "messageCreatedAt"
    >[],
  ): Promise<MessageWithAttachments> {
    return withPrimaryKeyCollisionRecovery(message, async (input) => {
      // Plain create path: no ignoreConflict, so a real duplicate throws
      // rather than returning null. A null here would be unexpected.
      const created = await this.createWithAttachmentsInternal(
        input,
        attachments,
      )
      if (!created) {
        throw new MessageShardUnavailableError(
          "createWithAttachments: insert returned no row",
        )
      }
      return created
    })
  }

  private async createWithAttachmentsInternal(
    message: CreateMessageInput,
    attachments: Omit<
      CreateAttachmentInput,
      "messageId" | "messageCreatedAt"
    >[],
    options?: { ignoreConflict?: boolean },
  ): Promise<MessageWithAttachments | null> {
    const db = await this.shardManager.getShardForWrite(message.workspaceId)

    return db.transaction(async (tx) => {
      // When ignoreConflict is set (create-or-update path), a duplicate row must
      // not throw — the dedup index rejects it and we return null so the caller
      // re-fetches. Without it (plain create path), a duplicate throws as before.
      const rows = options?.ignoreConflict
        ? await tx
            .insert(messageModel)
            .values(message as typeof messageModel.$inferInsert)
            .onConflictDoNothing({
              target: [
                messageModel.contactInboxId,
                messageModel.sourceId,
                messageModel.createdAt,
              ],
            })
            .returning()
        : await tx
            .insert(messageModel)
            .values(message as typeof messageModel.$inferInsert)
            .returning()
      const [newMessage] = rows

      if (!newMessage) {
        // Conflict under ignoreConflict: an equivalent message already exists.
        // Skip attachment inserts (they would reference a nonexistent message id)
        // and signal the conflict to the caller.
        return null
      }

      let messageAttachments: AttachmentModel[] = []

      if (attachments.length > 0) {
        const insertedAt = new Date()
        const attachmentValues = attachments.map((attachment) => ({
          ...attachment,
          // See `withCreatedAt`: never left to `defaultNow()`.
          createdAt: attachmentCreatedAt(
            attachment.createdAt,
            insertedAt,
            newMessage.createdAt,
          ),
          workspaceId: newMessage.workspaceId,
          conversationId: newMessage.conversationId,
          messageId: newMessage.id,
          messageCreatedAt: newMessage.createdAt,
        }))
        messageAttachments = (await tx
          .insert(attachmentModel)
          .values(attachmentValues as (typeof attachmentModel.$inferInsert)[])
          .returning()) as AttachmentModel[]
      }

      return {
        ...newMessage,
        attachments: messageAttachments,
      } as MessageWithAttachments
    })
  }

  async createOrUpdateWithAttachments(
    message: CreateMessageInput,
    attachments: Omit<
      CreateAttachmentInput,
      "messageId" | "messageCreatedAt"
    >[],
  ): Promise<{ result: MessageWithAttachments; isNew: boolean }> {
    if (message.sourceId && message.conversationId && message.workspaceId) {
      const lockKey = this.buildLockKey(
        message.conversationId,
        message.sourceId,
      )

      const buildExistingResult = async (
        existing: MessageModel,
      ): Promise<{ result: MessageWithAttachments; isNew: false }> => {
        const existingWithAttachments = await this.findById({
          id: existing.id,
          createdAt: existing.createdAt,
          conversationId: message.conversationId,
          workspaceId: message.workspaceId,
        })
        return {
          result: existingWithAttachments ?? { ...existing, attachments: [] },
          isNew: false,
        }
      }

      const resolveExisting = async (): Promise<{
        result: MessageWithAttachments
        isNew: boolean
      } | null> => {
        const existing = await this.findBySourceId(
          message.sourceId as string,
          message.conversationId,
          message.workspaceId,
          getSafeSinceTime(message.createdAt, ECHO_DEDUP_LOOKBACK_MS),
        )
        return existing ? await buildExistingResult(existing) : null
      }

      const doCreateOrUpdate = async (): Promise<{
        result: MessageWithAttachments
        isNew: boolean
      }> => {
        const existing = await resolveExisting()
        if (existing) {
          return existing
        }

        // Only a genuine DB error should throw; a dedup conflict is expected and
        // handled below as an idempotent no-op.
        let created: MessageWithAttachments | null
        try {
          created = await withPrimaryKeyCollisionRecovery(message, (input) =>
            this.createWithAttachmentsInternal(input, attachments, {
              ignoreConflict: true,
            }),
          )
        } catch (error) {
          this.logSaveFailure("createOrUpdateWithAttachments", message, error)
          throw error
        }
        if (created) {
          return { result: created, isNew: true }
        }

        // Conflict: idempotent no-op. Re-read via replica, then the write shard
        // (primary) which is guaranteed to see the conflicting row.
        const racedBase =
          (await this.findBySourceId(
            message.sourceId as string,
            message.conversationId,
            message.workspaceId,
            getSafeSinceTime(message.createdAt, ECHO_DEDUP_LOOKBACK_MS),
          )) ?? (await this.findOnWriteShardBySource(message))
        logger.info(
          {
            conversationId: message.conversationId,
            sourceId: message.sourceId,
            workspaceId: message.workspaceId,
          },
          "Duplicate message skipped (dedup conflict)",
        )
        if (racedBase) {
          return await buildExistingResult(racedBase)
        }
        // Unreachable in practice. Non-throwing best-effort.
        logger.warn(
          {
            conversationId: message.conversationId,
            sourceId: message.sourceId,
            workspaceId: message.workspaceId,
          },
          "Dedup conflict but row unreadable even on the write shard",
        )
        return {
          result: {
            ...(message as unknown as MessageModel),
            attachments: [],
          } as MessageWithAttachments,
          isNew: false,
        }
      }

      return this.executeWithLock(lockKey, doCreateOrUpdate)
    }
    // No sourceId to dedup on: plain create path, no ignoreConflict, so a real
    // duplicate throws rather than returning null.
    const created = await withPrimaryKeyCollisionRecovery(
      message,
      async (input) => {
        const result = await this.createWithAttachmentsInternal(
          input,
          attachments,
        )
        if (!result) {
          throw new MessageShardUnavailableError(
            "createOrUpdateWithAttachments: insert returned no row",
          )
        }
        return result
      },
    )
    return { result: created, isNew: true }
  }

  async findById({
    id,
    createdAt,
    conversationId,
    consistentRead,
    workspaceId,
  }: FindMessageByIdParams): Promise<MessageWithAttachments | null> {
    // A consistent read confirms a write: read the shards updateAcrossShards
    // writes, so a failing shard that cannot hold the row does not fail it.
    const shards = consistentRead
      ? this.mergeWriteShard(
          await this.getShardsForRange(createdAt, createdAt),
          await this.shardManager.getWriteShardInfo(workspaceId),
        )
      : await this.getConversationReadShards(createdAt, workspaceId)
    if (shards.length === 0) {
      if (consistentRead) {
        throw new MessageShardUnavailableError("No readable message shards")
      }
      return null
    }

    const query = async (shardClient: MessageShardDatabaseClient) => {
      const [message] = await shardClient
        .select()
        .from(messageModel)
        .where(
          and(
            eq(messageModel.id, id),
            matchesCreatedAt(messageModel.createdAt, createdAt),
            eq(messageModel.workspaceId, workspaceId),
            conversationId
              ? eq(messageModel.conversationId, conversationId)
              : undefined,
          ),
        )
        .limit(1)

      if (!message) {
        return null
      }

      const attachments = await this.queryAttachmentsForMessages(shardClient, [
        message,
      ])
      return { ...message, attachments } as MessageWithAttachments
    }

    for (const shardInfo of shards) {
      try {
        const found = consistentRead
          ? await this.shardManager.withShardClientForPrimary(
              shardInfo.shard,
              query,
            )
          : await this.shardManager.withShardClientForRead(
              shardInfo.shard,
              query,
            )
        if (found) {
          return found
        }
      } catch (error) {
        if (consistentRead) {
          throw this.toStorageError("findById", error)
        }
        logger.warn(
          { err: error, shardId: shardInfo.shard.id },
          "Shard query failed in findById",
        )
      }
    }

    return null
  }

  async findAIContextMessages(
    options: FindAIContextMessagesOptions,
  ): Promise<MessageModel[]> {
    if (!options.sinceTime) {
      throw new MessageShardUnavailableError(
        "sinceTime is required for sharded AI context reads",
      )
    }

    let shards: MessageShardTimeRangeInfo[]
    try {
      shards = await this.getConversationReadShards(
        options.sinceTime,
        options.workspaceId,
      )
    } catch (error) {
      throw this.toStorageError("select shards for AI context read", error)
    }

    if (shards.length === 0) {
      throw new MessageShardUnavailableError(
        "No message shards are available for AI context read",
      )
    }

    let marker: Pick<MessageModel, "createdAt" | "id"> | null = null
    if (options.markerMessageId) {
      const markerResults = await Promise.all(
        shards.map(async (shardInfo) => {
          try {
            return await this.shardManager.withShardClientForRead(
              shardInfo.shard,
              async (shardClient) => {
                const [result] = await shardClient
                  .select({
                    createdAt: messageModel.createdAt,
                    id: messageModel.id,
                  })
                  .from(messageModel)
                  .where(
                    and(
                      eq(messageModel.id, options.markerMessageId as string),
                      eq(messageModel.conversationId, options.conversationId),
                      eq(messageModel.workspaceId, options.workspaceId),
                    ),
                  )
                  .limit(1)
                return result ?? null
              },
            )
          } catch (error) {
            throw this.toStorageError("find AI context marker", error)
          }
        }),
      )

      marker = markerResults.find((result) => result !== null) ?? null
    }

    const shardResults = await Promise.all(
      shards.map(async (shardInfo): Promise<MessageModel[]> => {
        try {
          return await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) => {
              const whereConditions = [
                eq(messageModel.conversationId, options.conversationId),
                eq(messageModel.workspaceId, options.workspaceId),
                gte(messageModel.createdAt, options.sinceTime as Date),
              ]
              if (options.messageTypes && options.messageTypes.length > 0) {
                whereConditions.push(
                  inArray(messageModel.messageType, options.messageTypes),
                )
              }
              if (options.textNotNull) {
                whereConditions.push(isNotNull(messageModel.text))
              }

              if (marker) {
                const afterMarker = or(
                  gt(messageModel.createdAt, marker.createdAt),
                  and(
                    eq(messageModel.createdAt, marker.createdAt),
                    gt(messageModel.id, marker.id),
                  ),
                )
                if (afterMarker) {
                  whereConditions.push(afterMarker)
                }
              }

              return (await shardClient
                .select()
                .from(messageModel)
                .where(and(...whereConditions))
                .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
                .limit(options.limit)) as MessageModel[]
            },
          )
        } catch (error) {
          throw this.toStorageError("find AI context messages", error)
        }
      }),
    )

    return shardResults
      .flat()
      .sort(compareMessageDesc)
      .slice(0, options.limit)
      .reverse()
  }

  /**
   * One `workspaceId + conversationId + id` lookup per readable database, from
   * the conversation's floor when floors are trusted there. With no floor and no
   * `sinceTime` it probes every database's index in full, so a message the
   * listing shows is found, whatever its date. `sinceTime` is the caller's own
   * lower bound: with it, every database is read from it and no floor is read. A database that cannot be read fails the call.
   */
  async findTriggerMessage({
    conversationId,
    id,
    sinceTime,
    workspaceId,
  }: FindTriggerMessageOptions): Promise<MessageWithAttachments | null> {
    const action = "find message by id in conversation"
    const scans = this.readableOrThrow(
      action,
      await this.planScans(action, workspaceId, [conversationId], sinceTime),
    )
    try {
      const results = await Promise.all(
        scans.map(({ shard, lowerLimit }) =>
          this.shardManager.withShardClientForRead(shard, async (client) => {
            const [message] = await client
              .select()
              .from(messageModel)
              .where(
                and(
                  eq(messageModel.id, id),
                  eq(messageModel.conversationId, conversationId),
                  eq(messageModel.workspaceId, workspaceId),
                  lowerLimit
                    ? gte(messageModel.createdAt, lowerLimit)
                    : undefined,
                ),
              )
              .limit(1)
            if (!message) {
              return null
            }
            const attachments = await this.queryAttachmentsForMessages(client, [
              message,
            ])
            return { ...message, attachments } as MessageWithAttachments
          }),
        ),
      )
      return results.find((message) => message !== null) ?? null
    } catch (error) {
      throw this.toStorageError(action, error)
    }
  }

  async findRichResponseByButton({
    buttonId,
    contactInboxId,
    conversationId,
    messageId,
    sinceTime,
    workspaceId,
  }: FindRichResponseByButtonParams): Promise<RichResponseContentAttributes | null> {
    const lookupSinceTime =
      sinceTime ?? new Date(Date.now() - RICH_RESPONSE_FALLBACK_LOOKBACK_MS)
    const shards = await this.getConversationReadShards(
      lookupSinceTime,
      workspaceId,
    )
    if (shards.length === 0) {
      return null
    }

    if (messageId) {
      for (const shardInfo of shards) {
        try {
          const richResponse = await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) => {
              const [message] = await shardClient
                .select({ contentAttributes: messageModel.contentAttributes })
                .from(messageModel)
                .where(
                  and(
                    eq(messageModel.id, messageId),
                    eq(messageModel.workspaceId, workspaceId),
                    eq(messageModel.conversationId, conversationId),
                    eq(messageModel.contactInboxId, contactInboxId),
                    gte(messageModel.createdAt, lookupSinceTime),
                  ),
                )
                .limit(1)

              const richResponse =
                message?.contentAttributes?.richResponse ?? null
              if (!richResponse) {
                return null
              }
              return richResponse.buttonPayloads[buttonId]
                ? richResponse
                : { missingButtonPayload: true as const }
            },
          )
          if (richResponse === null) {
            continue
          }
          if ("missingButtonPayload" in richResponse) {
            return null
          }
          if (richResponse) {
            return richResponse
          }
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed in findRichResponseByButton by message id",
          )
        }
      }
    }

    const results = await Promise.all(
      shards.map(
        async (
          shardInfo,
        ): Promise<{
          createdAt: Date
          id: string
          richResponse: RichResponseContentAttributes
        } | null> => {
          try {
            return await this.shardManager.withShardClientForRead(
              shardInfo.shard,
              async (shardClient) => {
                const [message] = await shardClient
                  .select({
                    contentAttributes: messageModel.contentAttributes,
                    createdAt: messageModel.createdAt,
                    id: messageModel.id,
                  })
                  .from(messageModel)
                  .where(
                    and(
                      eq(messageModel.workspaceId, workspaceId),
                      eq(messageModel.conversationId, conversationId),
                      eq(messageModel.contactInboxId, contactInboxId),
                      gte(messageModel.createdAt, lookupSinceTime),
                      sql`${messageModel.contentAttributes}->'richResponse'->'buttonPayloads' ? ${buttonId}`,
                    ),
                  )
                  .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
                  .limit(1)

                const richResponse =
                  message?.contentAttributes?.richResponse ?? null
                return richResponse
                  ? {
                      createdAt: message.createdAt,
                      id: message.id,
                      richResponse,
                    }
                  : null
              },
            )
          } catch (error) {
            logger.warn(
              { err: error, shardId: shardInfo.shard.id },
              "Shard query failed in findRichResponseByButton by button id",
            )
            return null
          }
        },
      ),
    )

    return (
      results
        .filter((result): result is NonNullable<typeof result> => !!result)
        .sort(compareMessageDesc)[0]?.richResponse ?? null
    )
  }

  async findBySourceId(
    sourceId: string,
    conversationId: string,
    workspaceId: string,
    sinceTime?: Date,
  ): Promise<MessageModel | null> {
    if (!sinceTime) {
      throw new Error(
        "sinceTime is required for findBySourceId in sharded repository",
      )
    }

    const shards = await this.getShardsForRange(sinceTime, new Date())
    if (shards.length === 0) {
      return null
    }

    const results = await Promise.all(
      shards.map(async (shardInfo): Promise<MessageModel | null> => {
        try {
          return await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) => {
              const [message] = await shardClient
                .select()
                .from(messageModel)
                .where(
                  and(
                    eq(messageModel.sourceId, sourceId),
                    eq(messageModel.conversationId, conversationId),
                    eq(messageModel.workspaceId, workspaceId),
                    gte(messageModel.createdAt, sinceTime),
                  ),
                )
                .limit(1)
              return (message as MessageModel) ?? null
            },
          )
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed in findBySourceId",
          )
          return null
        }
      }),
    )

    const matches = results.filter((r): r is MessageModel => r !== null)
    if (matches.length <= 1) {
      return matches[0] ?? null
    }
    return matches.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    )[0]
  }

  async findManyBySourceIds({
    contactInboxIds,
    sourceIds,
    workspaceId,
    sinceTime,
    consistentRead = false,
  }: FindManyBySourceIdsParams): Promise<StoredMessageSourceRow[]> {
    if (contactInboxIds.length === 0 || sourceIds.length === 0) {
      return []
    }
    if (!sinceTime) {
      throw new Error(
        "sinceTime is required for findManyBySourceIds in sharded repository",
      )
    }

    const shards = await this.getConversationReadShards(sinceTime, workspaceId)
    if (shards.length === 0) {
      return []
    }

    const query = async (
      shardClient: MessageShardDatabaseClient,
    ): Promise<StoredMessageSourceRow[]> =>
      (await shardClient
        .select({
          id: messageModel.id,
          conversationId: messageModel.conversationId,
          contactInboxId: messageModel.contactInboxId,
          sourceId: messageModel.sourceId,
          createdAt: messageModel.createdAt,
          createdAtText: createdAtExactSql,
        })
        .from(messageModel)
        .where(
          and(
            eq(messageModel.workspaceId, workspaceId),
            inArray(messageModel.contactInboxId, contactInboxIds),
            inArray(messageModel.sourceId, sourceIds),
            gte(messageModel.createdAt, sinceTime),
          ),
        )) as StoredMessageSourceRow[]

    const shardResults = await Promise.all(
      shards.map(async (shardInfo): Promise<StoredMessageSourceRow[]> => {
        if (consistentRead) {
          // A replica may lag behind a just-stored row: read the primary, and
          // let a shard that cannot be read fail the call.
          return query(await this.shardManager.getShardClient(shardInfo.shard))
        }
        try {
          return await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            query,
          )
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed in findManyBySourceIds",
          )
          return []
        }
      }),
    )

    return shardResults.flat()
  }

  async findThreadAnchorsBySourceIds({
    contactInboxId,
    sourceIds,
    workspaceId,
    sinceTime,
  }: FindThreadAnchorsBySourceIdsParams): Promise<MessageSourceRow[]> {
    if (sourceIds.length === 0) {
      return []
    }

    const shards = await this.getConversationReadShards(sinceTime, workspaceId)
    const shardResults = await Promise.all(
      shards.map(
        async (shardInfo): Promise<MessageSourceRow[]> =>
          await this.shardManager.withShardClientForPrimary(
            shardInfo.shard,
            async (shardClient) =>
              (await shardClient
                .select({
                  id: messageModel.id,
                  conversationId: messageModel.conversationId,
                  contactInboxId: messageModel.contactInboxId,
                  sourceId: messageModel.sourceId,
                  createdAt: messageModel.createdAt,
                })
                .from(messageModel)
                .where(
                  and(
                    eq(messageModel.workspaceId, workspaceId),
                    eq(messageModel.contactInboxId, contactInboxId),
                    inArray(messageModel.sourceId, sourceIds),
                    gte(messageModel.createdAt, sinceTime),
                  ),
                )) as MessageSourceRow[],
          ),
      ),
    )
    return shardResults.flat()
  }

  async findEmailParent({
    contactInboxId,
    conversationId,
    messageId,
    sinceTime,
    workspaceId,
  }: FindEmailParentParams): Promise<EmailParentRow | null> {
    const shards = await this.getConversationReadShards(sinceTime, workspaceId)
    const shardResults = await Promise.all(
      shards.map(
        async (shardInfo): Promise<EmailParentRow | null> =>
          await this.shardManager.withShardClientForPrimary(
            shardInfo.shard,
            async (shardClient) => {
              const [row] = await shardClient
                .select({
                  id: messageModel.id,
                  contactInboxId: messageModel.contactInboxId,
                  sourceId: messageModel.sourceId,
                  contentAttributes: messageModel.contentAttributes,
                  createdAt: messageModel.createdAt,
                })
                .from(messageModel)
                .where(
                  and(
                    eq(messageModel.workspaceId, workspaceId),
                    eq(messageModel.conversationId, conversationId),
                    eq(messageModel.contactInboxId, contactInboxId),
                    isNotNull(messageModel.sourceId),
                    inArray(messageModel.messageType, ["incoming", "outgoing"]),
                    sql`${messageModel.contentAttributes} ? 'email'`,
                    gte(messageModel.createdAt, sinceTime),
                    messageId ? eq(messageModel.id, messageId) : undefined,
                  ),
                )
                .orderBy(desc(messageModel.createdAt))
                .limit(1)
              return (row as EmailParentRow | undefined) ?? null
            },
          ),
      ),
    )
    return (
      shardResults
        .flatMap((row) => (row ? [row] : []))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ??
      null
    )
  }

  async bulkPatchContentAttributes({
    patches,
    sinceTime,
    workspaceId,
  }: BulkPatchContentAttributesParams): Promise<void> {
    if (patches.length === 0) {
      return
    }
    if (!sinceTime) {
      throw new Error(
        "sinceTime is required for bulkPatchContentAttributes in sharded repository",
      )
    }

    const shards = await this.getConversationReadShards(sinceTime, workspaceId)
    if (shards.length === 0) {
      return
    }

    const mergeJsonb = (overlay: Record<string, unknown>) =>
      sql`COALESCE(${messageModel.contentAttributes}, '{}'::jsonb) || ${JSON.stringify(overlay)}::jsonb`

    await Promise.all(
      shards.map((shardInfo) =>
        withShardRetry(async () => {
          const shardClient = await this.shardManager.getShardClient(
            shardInfo.shard,
          )
          await shardClient.transaction(async (tx) => {
            for (const patch of patches) {
              await tx
                .update(messageModel)
                .set({
                  ...(patch.text === undefined ? {} : { text: patch.text }),
                  contentAttributes: mergeJsonb(patch.overlay),
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(messageModel.workspaceId, workspaceId),
                    eq(messageModel.contactInboxId, patch.contactInboxId),
                    eq(messageModel.sourceId, patch.sourceId),
                    gte(messageModel.createdAt, sinceTime),
                  ),
                )
            }
          })
        }),
      ),
    )
  }

  private async queryAttachmentOnShard(
    shardClient: MessageShardDatabaseClient,
    id: string,
    workspaceId: string,
    createdAtFloor?: Date,
  ): Promise<AttachmentLookupRow | null> {
    const [row] = await shardClient
      .select({
        id: attachmentModel.id,
        messageId: attachmentModel.messageId,
        messageCreatedAt: attachmentModel.messageCreatedAt,
        sourceId: attachmentModel.sourceId,
        originPath: attachmentModel.originPath,
        mimeType: attachmentModel.mimeType,
        size: attachmentModel.size,
        createdAt: attachmentModel.createdAt,
        keepOriginal: attachmentModel.keepOriginal,
      })
      .from(attachmentModel)
      .where(
        and(
          eq(attachmentModel.id, id),
          eq(attachmentModel.workspaceId, workspaceId),
          createdAtFloor
            ? gte(attachmentModel.createdAt, createdAtFloor)
            : undefined,
        ),
      )
      .limit(1)

    return (row as AttachmentLookupRow | undefined) ?? null
  }

  async findAttachmentById({
    id,
    workspaceId,
    messageCreatedAt,
  }: FindAttachmentByIdParams): Promise<AttachmentLookupRow | null> {
    // An attachment is never older than its message (see `attachmentCreatedAt`),
    // so a known parent time bounds the chunks the lookup touches.
    const createdAtFloor = messageCreatedAt
      ? new Date(messageCreatedAt.getTime() - ATTACHMENT_CREATED_AT_MARGIN_MS)
      : undefined

    // The attachment sits beside its message, which can be on any shard.
    const found = await this.onReadableShards(
      "find an attachment",
      workspaceId,
      (client) =>
        this.queryAttachmentOnShard(client, id, workspaceId, createdAtFloor),
    )
    return found.find((row) => row !== null) ?? null
  }

  async updateAttachment({
    id,
    workspaceId,
    createdAt,
    fields,
  }: UpdateAttachmentParams): Promise<number> {
    const updatedPerShard = await this.onReadableShards(
      "update an attachment",
      workspaceId,
      async (client) => {
        const updated = await client
          .update(attachmentModel)
          .set({
            ...fields,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(attachmentModel.id, id),
              eq(attachmentModel.workspaceId, workspaceId),
              matchesCreatedAt(attachmentModel.createdAt, createdAt),
            ),
          )
          .returning({ id: attachmentModel.id })
        return updated.length
      },
    )
    return updatedPerShard.reduce((total, count) => total + count, 0)
  }

  async findLastByConversation(
    conversationId: string,
    options?: FindLastByConversationOptions,
  ): Promise<MessageWithAttachments[]> {
    const limit = options?.limit ?? 1
    const sinceTime = options?.sinceTime

    if (!sinceTime) {
      throw new Error(
        "sinceTime is required for findLastByConversation in sharded repository",
      )
    }

    let shards: MessageShardTimeRangeInfo[]
    try {
      shards = await this.getConversationReadShards(
        sinceTime,
        options?.workspaceId,
      )
    } catch (error) {
      if (options?.requireCompleteResults) {
        throw this.toStorageError(
          "select shards for last messages by conversation",
          error,
        )
      }
      logger.warn(
        { err: error },
        "Shard selection failed in findLastByConversation",
      )
      return []
    }
    if (shards.length === 0) {
      if (options?.requireCompleteResults) {
        throw new MessageShardUnavailableError(
          "No message shards are available for last-message read",
        )
      }
      return []
    }

    // Query all relevant shards in parallel and merge by recency
    const shardResults = await Promise.all(
      shards.map(async (shardInfo): Promise<MessageWithAttachments[]> => {
        try {
          return await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) => {
              const whereConditions = [
                eq(messageModel.conversationId, conversationId),
                gte(messageModel.createdAt, sinceTime),
              ]
              if (options?.workspaceId) {
                whereConditions.push(
                  eq(messageModel.workspaceId, options.workspaceId),
                )
              }

              if (options?.messageTypes && options.messageTypes.length > 0) {
                whereConditions.push(
                  inArray(messageModel.messageType, options.messageTypes),
                )
              }

              const messages = await shardClient
                .select()
                .from(messageModel)
                .where(and(...whereConditions))
                .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
                .limit(limit)

              if (messages.length === 0) {
                return []
              }

              if (options?.withAttachments) {
                const attachmentsByMessageId =
                  await this.fetchAndGroupAttachments(shardClient, messages)
                return this.mapMessagesToWithAttachments(
                  messages as MessageModel[],
                  attachmentsByMessageId,
                )
              }

              if (options?.attachmentCountOnly) {
                const attachmentCountByMessageId =
                  await this.fetchAttachmentCounts(shardClient, messages)
                return this.mapMessagesToWithAttachmentCounts(
                  messages as MessageModel[],
                  attachmentCountByMessageId,
                )
              }

              return this.mapMessagesToWithAttachments(
                messages as MessageModel[],
                {},
              )
            },
          )
        } catch (error) {
          if (options?.requireCompleteResults) {
            throw this.toStorageError(
              "find last messages by conversation",
              error,
            )
          }
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed in findLastByConversation",
          )
          return []
        }
      }),
    )

    return shardResults.flat().sort(compareMessageDesc).slice(0, limit)
  }

  async findLastByConversations(
    lookups: LastMessageLookup[],
    options: FindLastByConversationsOptions,
  ): Promise<Map<string, MessageWithAttachments | null>> {
    // One lookup per conversation, the widest window if it is listed twice.
    const byConversation = new Map<string, LastMessageLookup>()
    for (const lookup of lookups) {
      const kept = byConversation.get(lookup.conversationId)
      if (!kept || lookup.sinceTime < kept.sinceTime) {
        byConversation.set(lookup.conversationId, lookup)
      }
    }
    const result = new Map<string, MessageWithAttachments | null>(
      [...byConversation.keys()].map((id) => [id, null]),
    )
    if (byConversation.size === 0) {
      return result
    }

    // Best effort, like the list that calls it: a database that cannot be
    // planned or read only loses its own conversations (logged).
    let plan: Awaited<ReturnType<typeof this.planLastMessageReads>>
    try {
      plan = await this.planLastMessageReads(
        [...byConversation.values()],
        options.workspaceId,
      )
    } catch (error) {
      logger.warn(
        { err: error },
        "Shard selection failed in findLastByConversations",
      )
      return result
    }

    const shardResults = await Promise.all(
      plan.map(async ({ shard, lookups: shardLookups }) => {
        try {
          return await this.shardManager.withShardClientForRead(
            shard.shard,
            (shardClient) =>
              readLastMessagesFromShard(shardClient, {
                attachCounts: async (messages) =>
                  this.mapMessagesToWithAttachmentCounts(
                    messages,
                    await this.fetchAttachmentCounts(shardClient, messages),
                  ),
                lookups: shardLookups,
                workspaceId: options.workspaceId,
              }),
          )
        } catch (error) {
          logger.warn(
            { err: error, shardId: shard.shard.id },
            "Shard query failed in findLastByConversations",
          )
          return []
        }
      }),
    )

    for (const message of shardResults.flat()) {
      const current = result.get(message.conversationId)
      if (!current || compareMessageDesc(message, current) < 0) {
        result.set(message.conversationId, message)
      }
    }
    return result
  }

  async findManyByConversation(
    conversationId: string,
    options: FindManyByConversationOptions,
  ): Promise<MessageModel[]> {
    const sinceTime = options.sinceTime

    if (!sinceTime) {
      throw new Error(
        "sinceTime is required for findManyByConversation in sharded repository",
      )
    }

    let shards: MessageShardTimeRangeInfo[]
    try {
      shards = await this.getConversationReadShards(
        sinceTime,
        options.workspaceId,
      )
    } catch (error) {
      if (options.requireCompleteResults) {
        throw this.toStorageError(
          "select shards for messages by conversation",
          error,
        )
      }
      logger.warn(
        { err: error },
        "Shard selection failed in findManyByConversation",
      )
      return []
    }
    if (shards.length === 0) {
      if (options.requireCompleteResults) {
        throw new MessageShardUnavailableError(
          "No message shards are available for conversation read",
        )
      }
      return []
    }

    // Query all relevant shards in parallel and merge by recency
    const shardResults = await Promise.all(
      shards.map(async (shardInfo): Promise<MessageModel[]> => {
        try {
          return await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) => {
              const whereConditions = [
                eq(messageModel.conversationId, conversationId),
                gte(messageModel.createdAt, sinceTime),
              ]
              if (options.workspaceId) {
                whereConditions.push(
                  eq(messageModel.workspaceId, options.workspaceId),
                )
              }

              if (options.messageTypes && options.messageTypes.length > 0) {
                whereConditions.push(
                  inArray(messageModel.messageType, options.messageTypes),
                )
              }

              if (options.textNotNull) {
                whereConditions.push(isNotNull(messageModel.text))
              }

              const messages = await shardClient
                .select()
                .from(messageModel)
                .where(and(...whereConditions))
                .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
                .limit(options.limit)

              return messages as MessageModel[]
            },
          )
        } catch (error) {
          if (options.requireCompleteResults) {
            throw this.toStorageError("find messages by conversation", error)
          }
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed in findManyByConversation",
          )
          return []
        }
      }),
    )

    return shardResults.flat().sort(compareMessageDesc).slice(0, options.limit)
  }

  async findOutgoingBefore(
    params: FindOutgoingBeforeParams,
  ): Promise<OutgoingBotMessage[]> {
    const { before, conversationId, limit, since, workspaceId } = params

    let shards: MessageShardTimeRangeInfo[]
    try {
      const timeRangeShards = await this.getShardsForRange(
        since,
        new Date(before.createdAt),
      )
      const writeShard = await this.shardManager.getWriteShardInfo(workspaceId)
      shards = this.mergeWriteShard(timeRangeShards, writeShard)
    } catch (error) {
      throw this.toStorageError("select shards for outgoing history", error)
    }
    if (shards.length === 0) {
      throw new MessageShardUnavailableError(
        "No message shards are available for outgoing history read",
      )
    }

    const beforeAt = sql`${before.createdAt}::timestamptz`
    const olderThanBefore = or(
      sql`${messageModel.createdAt} < ${beforeAt}`,
      and(
        sql`${messageModel.createdAt} = ${beforeAt}`,
        lt(messageModel.id, before.id),
      ),
    )

    const shardResults = await Promise.all(
      shards.map(async (shardInfo): Promise<OutgoingBotMessage[]> => {
        try {
          // Always the primary: a lagging replica could miss a newer bot
          // message and make an older broadcast message look like the latest
          // bot content, a permanent false attribution. One bounded page per
          // job run, so the extra primary load is small.
          const shardClient = await this.shardManager.getShardClient(
            shardInfo.shard,
          )
          return await shardClient
            .select({
              contentAttributes: messageModel.contentAttributes,
              createdAtExact: createdAtExactSql,
              id: messageModel.id,
            })
            .from(messageModel)
            .where(
              and(
                eq(messageModel.conversationId, conversationId),
                eq(messageModel.workspaceId, workspaceId),
                gte(messageModel.createdAt, since),
                olderThanBefore,
                eq(messageModel.messageType, "outgoing"),
                inArray(messageModel.senderType, ["bot", "system"]),
                eq(messageModel.type, "message"),
                isNull(messageModel.sendError),
              ),
            )
            .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
            .limit(limit)
        } catch (error) {
          throw this.toStorageError("find outgoing messages before", error)
        }
      }),
    )

    return shardResults.flat().sort(compareOutgoingDesc).slice(0, limit)
  }

  /**
   * Windows newest first from `before`, stopping at the first window with a row
   * (an EXISTS): the common answer (a recent earlier message) reads one window,
   * and a floor bounds the "no earlier message" answer. Always the primaries: a
   * lagging replica could miss the earlier message and make a later reply look
   * like the first one.
   */
  async hasIncomingBefore(params: HasIncomingBeforeParams): Promise<boolean> {
    const { before, contactInboxId, conversationId, workspaceId } = params
    // A contact has ONE direct-message conversation (unique index on
    // `contactId` where `sourceId` is null) and this counts direct messages
    // only, so the conversation filter cannot hide an earlier one.
    const scans = this.readableOrThrow(
      "hasIncomingBefore",
      await this.planScans("hasIncomingBefore", workspaceId, [conversationId]),
    )
    const hits = await Promise.all(
      scans.map(async (scan): Promise<boolean> => {
        try {
          for (const window of planWindows({
            anchor: new Date(before.createdAt),
            lowerLimit: scan.lowerLimit,
          })) {
            const [row] = await buildEarlierIncomingWindowQuery(
              scan.client,
              window,
              { before, contactInboxId, conversationId, workspaceId },
            )
            if (row) {
              return true
            }
          }
          return false
        } catch (error) {
          throw this.toStorageError("find an earlier incoming message", error)
        }
      }),
    )
    return hits.some(Boolean)
  }

  async listEligibleDirectMessages(
    params: ListEligibleDirectMessagesParams,
  ): Promise<EligibleDirectMessage[]> {
    // The caller's own lower bound is the plan: every readable database is read
    // from it, with no floor lookup.
    const scans = this.readableOrThrow(
      "listEligibleDirectMessages",
      await this.planScans(
        "listEligibleDirectMessages",
        params.workspaceId,
        [],
        exactBoundFloor(params.createdAfter),
      ),
    )
    const pages = await Promise.all(
      scans.map(async (scan) => {
        try {
          return await queryEligibleDirectMessages(scan.client, params)
        } catch (error) {
          throw this.toStorageError("list eligible direct messages", error)
        }
      }),
    )
    return pages
      .flat()
      .sort(compareEligibleDirectMessages)
      .slice(0, params.limit)
  }

  async findManyByIds(
    ids: string[],
    contactInboxId: string,
    sinceTime?: Date,
    workspaceId?: string,
  ): Promise<MessageTextWithFileTypes[]> {
    if (ids.length === 0) {
      return []
    }

    if (!sinceTime) {
      throw new Error(
        "sinceTime is required for findManyByIds in sharded repository",
      )
    }

    const timeRangeShards = await this.getShardsForRange(sinceTime, new Date())
    const writeShard = workspaceId
      ? await this.shardManager.getWriteShardInfo(workspaceId)
      : null
    const shards = this.mergeWriteShard(timeRangeShards, writeShard)
    if (shards.length === 0) {
      return []
    }

    // Query all shards in parallel and deduplicate
    const shardResults = await Promise.all(
      shards.map(async (shardInfo): Promise<MessageTextWithFileTypes[]> => {
        try {
          return await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) => {
              const messages = await shardClient
                .select({
                  id: messageModel.id,
                  text: messageModel.text,
                  createdAt: messageModel.createdAt,
                  workspaceId: messageModel.workspaceId,
                  conversationId: messageModel.conversationId,
                })
                .from(messageModel)
                .where(
                  and(
                    eq(messageModel.contactInboxId, contactInboxId),
                    inArray(messageModel.id, ids),
                    gte(messageModel.createdAt, sinceTime),
                  ),
                )
              return await this.withAttachmentFileTypes(shardClient, messages)
            },
          )
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed in findManyByIds",
          )
          return []
        }
      }),
    )

    const seen = new Set<string>()
    return shardResults.flat().filter((m) => {
      if (seen.has(m.id)) {
        return false
      }
      seen.add(m.id)
      return true
    })
  }

  async findManyByRefs(
    params: FindManyByRefsParams,
  ): Promise<MessageTextWithFileTypes[]> {
    if (params.refs.length === 0) {
      return []
    }

    // A queued ref's `createdAt` is only a time bound, so the row is looked up on
    // every readable database (an imported row can sit on an older one). A
    // database that cannot be read throws (see findManyForTranslation): a message
    // that could not be read must not look missing, so the job retries.
    const shardResults = await this.onReadableShards(
      "find messages by refs",
      params.workspaceId,
      async (client): Promise<MessageTextWithFileTypes[]> =>
        await this.withAttachmentFileTypes(
          client,
          await buildMessagesByRefsQuery(client, params),
        ),
    )

    const seen = new Set<string>()
    return shardResults.flat().filter((message) => {
      if (seen.has(message.id)) {
        return false
      }
      seen.add(message.id)
      return true
    })
  }

  async findManyForTranslation(
    workspaceId: string,
    refs: MessageRef[],
  ): Promise<MessageForTranslation[]> {
    if (refs.length === 0) {
      return []
    }

    const oldest = new Date(
      Math.min(...refs.map((ref) => ref.createdAt.getTime())),
    )
    const shards = await this.getConversationReadShards(oldest, workspaceId)
    if (shards.length === 0) {
      return []
    }

    const refMatch = or(
      ...refs.map((ref) =>
        and(
          eq(messageModel.id, ref.id),
          matchesCreatedAt(messageModel.createdAt, ref.createdAt),
        ),
      ),
    )

    // A failing shard throws instead of being skipped: a missing message reads
    // as edited or deleted to the caller, which would drop a finished
    // translation or skip the message for good. Throwing lets the job retry.
    const shardResults = await Promise.all(
      shards.map(
        (shardInfo): Promise<MessageForTranslation[]> =>
          this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) =>
              await shardClient
                .select({
                  id: messageModel.id,
                  createdAt: messageModel.createdAt,
                  conversationId: messageModel.conversationId,
                  contactInboxId: messageModel.contactInboxId,
                  direction: messageModel.messageType,
                  type: messageModel.type,
                  contentType: messageModel.contentType,
                  text: messageModel.text,
                  deletedAt: messageModel.deletedAt,
                })
                .from(messageModel)
                .where(
                  and(eq(messageModel.workspaceId, workspaceId), refMatch),
                ),
          ),
      ),
    )

    const seen = new Set<string>()
    return shardResults.flat().filter((message) => {
      if (seen.has(message.id)) {
        return false
      }
      seen.add(message.id)
      return true
    })
  }

  async findInboundTextBefore(params: {
    workspaceId: string
    conversationId: string
    before: Date
    sinceTime: Date
    limit: number
  }): Promise<TranslationContextMessage[]> {
    const { workspaceId, conversationId, before, sinceTime, limit } = params
    if (limit <= 0) {
      return []
    }
    const shards = await this.getConversationReadShards(sinceTime, workspaceId)
    if (shards.length === 0) {
      return []
    }

    const shardResults = await Promise.all(
      shards.map(async (shardInfo): Promise<TranslationContextMessage[]> => {
        try {
          return await this.shardManager.withShardClientForRead(
            shardInfo.shard,
            async (shardClient) => {
              const rows = await shardClient
                .select({
                  id: messageModel.id,
                  createdAt: messageModel.createdAt,
                  text: messageModel.text,
                })
                .from(messageModel)
                .where(
                  and(
                    eq(messageModel.conversationId, conversationId),
                    eq(messageModel.workspaceId, workspaceId),
                    eq(messageModel.messageType, "incoming"),
                    eq(messageModel.type, "message"),
                    eq(messageModel.contentType, "text"),
                    isNotNull(messageModel.text),
                    isNull(messageModel.deletedAt),
                    gte(messageModel.createdAt, sinceTime),
                    lt(messageModel.createdAt, before),
                  ),
                )
                .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
                .limit(limit)
              return rows.flatMap((row) =>
                row.text === null
                  ? []
                  : [{ id: row.id, createdAt: row.createdAt, text: row.text }],
              )
            },
          )
        } catch (error) {
          logger.warn(
            { err: error, shardId: shardInfo.shard.id },
            "Shard query failed in findInboundTextBefore",
          )
          return []
        }
      }),
    )

    return shardResults.flat().sort(compareMessageDesc).slice(0, limit)
  }

  /**
   * Every database a listing of this workspace may read: the registered ones
   * (cached for a short while) plus the workspace's CURRENT write shard, which
   * the cache may not know yet when a shard was activated moments ago, so it
   * is added when the cached list lacks it. One entry per physical database. A
   * database that cannot be reached is reported as `unavailable`, not thrown.
   */
  private async discoverWorkspaceShards(workspaceId: string): Promise<{
    readable: ReadableShard[]
    unavailable: UnavailableShard[]
  }> {
    const [cached, writeShard] = await Promise.all([
      this.shardManager.discoverReadableShards(),
      withShardRetry(() => this.shardManager.getWriteShardInfo(workspaceId)),
    ])
    if (!writeShard) {
      return cached
    }
    let writeClient: MessageShardDatabaseClient
    try {
      writeClient = await withShardRetry(() =>
        this.shardManager.getShardClient(writeShard.shard),
      )
    } catch (error) {
      return {
        readable: cached.readable,
        unavailable: [
          ...cached.unavailable,
          { error, shard: writeShard.shard },
        ],
      }
    }
    if (cached.readable.some((entry) => entry.client === writeClient)) {
      return cached
    }
    return {
      readable: [
        ...cached.readable,
        { client: writeClient, shard: writeShard.shard },
      ],
      unavailable: cached.unavailable,
    }
  }

  /**
   * The plan of a read: the databases to read, each with where to start, and
   * those that could not be reached or planned. `conversationIds` feed the
   * floors: a verified database without a floor row of any of them is skipped,
   * the rest are read from the oldest floor. `[]` means "unknown": every
   * database is read from the beginning of time (contact inbox listings), with
   * no floor. `notBefore` is a lower bound that is part of the question, never a
   * guess of where history starts: when given, every readable database is read
   * from it and the floors are not consulted. Callers that cannot treat "could not read" as
   * "no rows" pass the plan through `readableOrThrow`.
   */
  private async planScans(
    action: string,
    workspaceId: string,
    conversationIds: string[],
    notBefore?: Date,
  ): Promise<TimelinePlan> {
    try {
      const discovered = await this.discoverWorkspaceShards(workspaceId)
      // A caller's own bound is enough: read every readable database from it and
      // skip the floor-state query (the hot per-message trigger lookups).
      if (notBefore) {
        return {
          readable: discovered.readable.map((entry) => ({
            ...entry,
            conversationIds: [],
            lowerLimit: notBefore,
          })),
          unavailable: discovered.unavailable,
        }
      }
      const plan = await planConversationFloors({
        conversationIds,
        readable: discovered.readable,
        workspaceId,
      })
      return {
        readable: plan.readable,
        unavailable: [...discovered.unavailable, ...plan.unavailable],
      }
    } catch (error) {
      throw this.toStorageError(action, error)
    }
  }

  /**
   * The readable databases of a discovery or a plan, or a storage error for the
   * first one that could not be reached: for callers where "could not read"
   * must never look like "no rows".
   */
  private readableOrThrow<Entry>(
    action: string,
    discovered: { readable: Entry[]; unavailable: UnavailableShard[] },
  ): Entry[] {
    const [unavailable] = discovered.unavailable
    if (unavailable) {
      throw this.toStorageError(action, unavailable.error)
    }
    return discovered.readable
  }

  /**
   * One page of a timeline over a plan: each window of each database is read by
   * `buildWindowQuery`, and a database that cannot be read is surfaced as a
   * storage error.
   */
  private async readPage<Row extends TimelineRow>(
    action: string,
    {
      cursor,
      failurePolicy,
      limit,
    }: Pick<ReadTimelineParams<Row>, "cursor" | "failurePolicy" | "limit">,
    plan: TimelinePlan,
    buildWindowQuery: (
      client: MessageShardDatabaseClient,
      request: WindowRequest,
    ) => PromiseLike<Row[]>,
  ): Promise<TimelinePage<Row>> {
    try {
      return await readTimeline({
        cursor,
        failurePolicy,
        limit,
        now: new Date(),
        plan,
        queryShardWindow: (request) =>
          this.shardManager.withShardClientForRead(
            request.scan.shard,
            async (client) => await buildWindowQuery(client, request),
          ),
      })
    } catch (error) {
      throw this.toStorageError(action, error)
    }
  }

  /**
   * The attachments of the final page, loaded once per database for the rows
   * that came from it, then attached to their message.
   */
  private async withPageAttachments(
    entries: TimelineEntry<ListedMessageRow>[],
  ): Promise<MessageWithAttachments[]> {
    const rowsByShard = new Map<
      string,
      { rows: ListedMessageRow[]; shard: ShardConfig }
    >()
    for (const { row, shard } of entries) {
      const group = rowsByShard.get(shard.id) ?? { rows: [], shard }
      group.rows.push(row)
      rowsByShard.set(shard.id, group)
    }
    const loaded = await Promise.all(
      [...rowsByShard].map(async ([shardId, { rows, shard }]) => {
        const attachments = await withShardRetry(() =>
          this.shardManager.withShardClientForRead(shard, (client) =>
            this.fetchAndGroupAttachments(client, rows),
          ),
        )
        return [shardId, attachments] as const
      }),
    )
    const attachmentsByShard = new Map(loaded)
    return entries.map(({ row, shard }) => {
      // `createdAtText` only feeds the cursor; it is not part of a message.
      const { createdAtText: _createdAtText, ...message } = row
      return {
        ...message,
        attachments:
          attachmentsByShard.get(shard.id)?.[messageRefKey(row)] ?? [],
      }
    })
  }

  /** One inbox page of messages over a plan: fail closed, attachments of the final page only. */
  private async listMessagesPage(
    action: string,
    pagination: Pagination,
    plan: TimelinePlan,
    buildWindowQuery: (
      client: MessageShardDatabaseClient,
      request: WindowRequest,
    ) => PromiseLike<ListedMessageRow[]>,
  ): Promise<PaginatedMessages> {
    const page = await this.readPage(
      action,
      {
        cursor: pagination.cursor,
        failurePolicy: "failClosed",
        limit: pagination.limit,
      },
      plan,
      buildWindowQuery,
    )
    try {
      return {
        data: await this.withPageAttachments(page.entries),
        nextCursor: page.nextCursor,
      }
    } catch (error) {
      throw this.toStorageError(`${action} attachments`, error)
    }
  }

  async listByConversation(
    query: ListConversationMessagesQuery,
  ): Promise<PaginatedMessages> {
    const plan = await this.planScans("listByConversation", query.workspaceId, [
      query.conversationId,
    ])
    return await this.listMessagesPage(
      "listByConversation",
      query.pagination,
      plan,
      (client, request) => buildConversationWindowQuery(client, request, query),
    )
  }

  async listByContactInbox(
    query: ListContactInboxMessagesQuery,
  ): Promise<PaginatedMessages> {
    const plan = await this.planScans(
      "listByContactInbox",
      query.workspaceId,
      [],
    )
    return await this.listMessagesPage(
      "listByContactInbox",
      query.pagination,
      plan,
      (client, request) => buildContactInboxWindowQuery(client, request, query),
    )
  }

  async listComments(query: ListCommentsQuery): Promise<PaginatedComments> {
    const { contactInboxIds, conversationIds } = query.filter
    if (conversationIds.length === 0 || contactInboxIds.length === 0) {
      return { data: [], nextCursor: null }
    }
    const { cursor, limit } = query.pagination
    const plan = await this.planScans(
      "listComments",
      query.workspaceId,
      conversationIds,
    )
    const page = await this.readPage(
      "listComments",
      { cursor, failurePolicy: "partial", limit },
      plan,
      (client, request) => buildCommentWindowQuery(client, request, query),
    )
    return {
      data: page.entries.map(({ row }) => row),
      nextCursor: page.nextCursor,
      ...(page.hasPartialResults && { hasPartialResults: true }),
    }
  }

  async countComments(query: {
    filter: CommentListFilter
    limit: number
    workspaceId: string
  }): Promise<{ capped: boolean; count: number }> {
    if (
      query.filter.conversationIds.length === 0 ||
      query.filter.contactInboxIds.length === 0
    ) {
      return { capped: false, count: 0 }
    }
    const scans = this.readableOrThrow(
      "countComments",
      await this.planScans(
        "countComments",
        query.workspaceId,
        query.filter.conversationIds,
      ),
    )

    let count = 0
    for (const scan of scans) {
      const remaining = query.limit + 1 - count
      if (remaining <= 0) {
        break
      }
      const rows = await withShardRetry(() =>
        this.shardManager.withShardClientForRead(
          scan.shard,
          async (shardClient) =>
            await shardClient
              .select({ id: messageModel.id })
              .from(messageModel)
              .where(
                and(
                  ...commentFilterConditions(
                    { ...query.filter, conversationIds: scan.conversationIds },
                    query.workspaceId,
                  ),
                  ...windowBounds({ lower: scan.lowerLimit, upper: null }),
                ),
              )
              .limit(remaining),
        ),
      ).catch((error: unknown) => {
        throw this.toStorageError("countComments", error)
      })
      count += rows.length
    }
    return count > query.limit
      ? { capped: true, count: query.limit }
      : { capped: false, count }
  }

  patchMessageAttributes(
    messageId: string,
    workspaceId: string,
    patch: { hidden?: boolean; liked?: boolean },
    createdAt: Date,
  ): Promise<{ id: string } | null> {
    const keys = Object.entries(patch).flatMap(([key, value]) =>
      value === undefined ? [] : [sql`${key}::text, ${value}::boolean`],
    )
    if (keys.length === 0) {
      return Promise.resolve(null)
    }
    return this.updateAcrossShards(
      messageId,
      workspaceId,
      {
        attributes: sql`COALESCE(${messageModel.attributes}, '{}'::jsonb) || jsonb_build_object(${sql.join(keys, sql`, `)})`,
      },
      "patchMessageAttributes",
      createdAt,
    )
  }
}
