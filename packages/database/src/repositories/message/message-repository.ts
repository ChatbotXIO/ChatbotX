import { z } from "zod"
import type { RichResponseContentAttributes } from "../../schema"
import type { StatementTimeout } from "../../statement-timeout"
import type { AttachmentModel, MessageModel } from "../../types"

/** The parent message columns an attachment lookup or write needs. */
export type AttachmentParent = Pick<
  MessageModel,
  "id" | "createdAt" | "workspaceId" | "conversationId"
>

/** A queued message's text plus the file types attached to it (keyword
 * rules match image/video attachments, not just text). `createdAt` is the
 * other half of the message key, so a caller can order or match by it. */
export type MessageTextWithFileTypes = Pick<
  MessageModel,
  "id" | "text" | "createdAt"
> & {
  attachmentFileTypes: AttachmentModel["fileType"][]
}

/** A message reference as stored on `MessageTranslation` / job payloads. */
export type MessageRef = { id: string; createdAt: Date }

/** The columns translation needs to decide whether, and what, to translate. */
export type MessageForTranslation = Pick<
  MessageModel,
  | "id"
  | "createdAt"
  | "conversationId"
  | "contactInboxId"
  | "contentType"
  | "text"
  | "deletedAt"
  | "type"
> & {
  /** `Message.messageType`: `incoming` | `outgoing` | `activity`. */
  direction: MessageModel["messageType"]
}

/** One earlier customer message, handed to the translator as language context. */
export type TranslationContextMessage = {
  id: string
  createdAt: Date
  text: string
}

/** The closed set of attribute keys that mark one message-quota charge as taken. */
export const messageQuotaMarkerKeys = z.enum([
  "quotaChargedHide",
  "quotaChargedSkip",
])
export type MessageQuotaMarkerKey = z.infer<typeof messageQuotaMarkerKeys>

export interface CreateMessageInput {
  contactInboxId: string
  contentAttributes?: Record<string, unknown> | null
  contentType: "text" | "location" | "refLink"
  conversationId: string
  createdAt?: Date
  id?: string
  messageType: "incoming" | "outgoing" | "activity"
  parentId?: string | null
  senderId?: string | null
  senderType: "bot" | "contact" | "system" | "user" | "api"
  sourceId?: string | null
  text?: string | null
  type?: "message" | "comment"
  updatedAt?: Date
  workspaceId: string
}

export interface CreateMessageResult {
  isNew: boolean
  message: MessageModel
}

export interface CreateAttachmentInput {
  conversationId: string
  createdAt?: Date
  fileType: "image" | "video" | "audio" | "gif" | "file"
  height?: number | null
  // true: never re-encode (image sent as a file). null/undefined: a photo.
  keepOriginal?: boolean | null
  messageCreatedAt: Date
  messageId: string
  mimeType: string
  name?: string | null
  originPath: string
  size?: number
  sourceId?: string | null
  thumbnailPath?: string | null
  width?: number | null
  workspaceId: string
}

export type BulkCreateAttachmentInput = CreateAttachmentInput & { id: string }

export interface MessageWithAttachments extends MessageModel {
  attachmentCount?: number
  attachments: AttachmentModel[]
}

export interface PaginationCursor {
  createdAt: Date
  /**
   * `createdAt` as exact text with microseconds, cast to `timestamptz` by the
   * keyset compare. Message and comment pages keep this: a `Date` holds
   * milliseconds and would skip or repeat rows created within the same
   * millisecond.
   */
  createdAtText?: string
  id: string
  /** Accepted from older cursors and ignored: every database is read after the same cursor. */
  shardId?: string
}

export interface Pagination {
  cursor?: PaginationCursor
  limit: number
}

export interface PaginatedMessages {
  data: MessageWithAttachments[]
  nextCursor: PaginationCursor | null
}

/**
 * The messages of one conversation, optionally of one of its contact inboxes.
 * Read with the conversation's floors, so a database with no row of it is
 * skipped and the others are read from its oldest row.
 */
export interface ListConversationMessagesQuery {
  contactInboxId?: string
  conversationId: string
  pagination: Pagination
  workspaceId: string
}

/** The messages of one contact inbox: every database, unbounded, merged. */
export interface ListContactInboxMessagesQuery {
  contactInboxId: string
  pagination: Pagination
  workspaceId: string
}

/** Which comments of which conversations to list. */
export interface CommentListFilter {
  /**
   * Only comments whose `contactInboxId` is one of these: a post is its inbox's,
   * so a contact who also reaches us through another inbox never leaks that
   * inbox's comments in.
   */
  contactInboxIds: string[]
  /** The conversations whose comments are listed (one per commenter of a post). */
  conversationIds: string[]
  /** Leave out the comments the page sent (outgoing messages): only customers' comments. */
  excludePageReplies?: boolean
  /** Only comments that carry a phone number (the shared phone rule). */
  hasPhone?: boolean
  /**
   * Search the text as a viewer without phone permission sees it: phone numbers
   * masked first, so a search can never probe one (also not with separators).
   */
  redactPhones?: boolean
  /** Case-insensitive substring of the comment text. */
  search?: string
}

export interface ListCommentsQuery {
  filter: CommentListFilter
  pagination: Pagination
  workspaceId: string
}

/** A listed comment with its exact creation instant, for the next page's cursor. */
export type ListedComment = MessageModel & { createdAtText: string }

export interface PaginatedComments {
  data: ListedComment[]
  hasPartialResults?: boolean
  nextCursor: PaginationCursor | null
}

export interface FindLastByConversationOptions {
  attachmentCountOnly?: boolean
  limit?: number
  messageTypes?: ("incoming" | "outgoing" | "activity")[]
  requireCompleteResults?: boolean
  sinceTime?: Date
  withAttachments?: boolean
  workspaceId: string
}

/**
 * One conversation of a batched last-message read: `sinceTime` is the lower
 * time bound of that conversation, exactly as in `FindLastByConversationOptions`.
 */
export interface LastMessageLookup {
  conversationId: string
  sinceTime: Date
}

export interface FindLastByConversationsOptions {
  workspaceId: string
}

export interface FindManyByConversationOptions {
  limit: number
  messageTypes?: ("incoming" | "outgoing" | "activity")[]
  requireCompleteResults?: boolean
  sinceTime?: Date
  textNotNull?: boolean
  workspaceId: string
}

export interface FindOutgoingBeforeParams {
  /**
   * Exclusive upper bound: only messages strictly older than this
   * `(createdAt, id)` tuple. `createdAt` is timestamptz text (an ISO string, or
   * a row's `createdAtExact`), bound with `::timestamptz`, so a row's
   * microseconds are never truncated by a JS `Date`.
   */
  before: { createdAt: string; id: string }
  conversationId: string
  limit: number
  /** Inclusive lower bound on `createdAt`. */
  since: Date
  workspaceId: string
}

/** One message of a direct conversation that counts for a conversation start. */
export type EligibleDirectMessage = {
  id: string
  createdAt: Date
  /** The exact stored time as UTC microsecond text (sorts as text). */
  createdAtText: string
  messageType: "incoming" | "outgoing"
}

/** Oldest first by exact stored time, then by id (numeric, ids are bigints). */
export const compareEligibleDirectMessages = (
  a: Pick<EligibleDirectMessage, "createdAtText" | "id">,
  b: Pick<EligibleDirectMessage, "createdAtText" | "id">,
): number => {
  if (a.createdAtText !== b.createdAtText) {
    return a.createdAtText < b.createdAtText ? -1 : 1
  }
  const left = BigInt(a.id)
  const right = BigInt(b.id)
  if (left === right) {
    return 0
  }
  return left < right ? -1 : 1
}

/** A point in time as exact timestamptz text, moved by whole microseconds in PostgreSQL. */
export type ExactTimeBound = { at: string; plusMicros?: number }

export interface ListEligibleDirectMessagesParams {
  /** Resume strictly after this `(createdAt, id)` tuple; `createdAt` is timestamptz text. */
  after?: { createdAt: string; id: string }
  contactInboxId: string
  /** The contact's direct conversations (one contact inbox can have several email threads). */
  conversationIds: string[]
  /** Exclusive lower bound on `createdAt`. */
  createdAfter: ExactTimeBound
  /** Inclusive upper bound on `createdAt`. */
  createdThrough: ExactTimeBound
  incomingOnly: boolean
  limit: number
  workspaceId: string
}

export interface HasIncomingBeforeParams {
  /**
   * Exclusive upper bound: an incoming message strictly older than this
   * `(createdAt, id)` tuple. `createdAt` is timestamptz text (an ISO string),
   * bound with `::timestamptz`.
   */
  before: { createdAt: string; id: string }
  contactInboxId: string
  /**
   * The conversation the message belongs to (a contact has one direct-message
   * conversation, which holds every direct message of its contact inboxes).
   * Its floor bounds the search; there is no guessed lower bound.
   */
  conversationId: string
  workspaceId: string
}

/** The columns a "what did the bot last send" classification needs. */
export type OutgoingBotMessage = Pick<
  MessageModel,
  "contentAttributes" | "id"
> & {
  /**
   * `createdAt` to the microsecond, as fixed-width UTC text
   * (`YYYY-MM-DDTHH:MI:SS.USZ`): sorts lexicographically and feeds back into
   * `before.createdAt` without loss. A JS `Date` is millisecond-only.
   */
  createdAtExact: string
}

export interface FindAIContextMessagesOptions {
  conversationId: string
  limit: number
  markerMessageId: string | null
  messageTypes?: ("incoming" | "outgoing" | "activity")[]
  sinceTime?: Date
  textNotNull?: boolean
  workspaceId: string
}

export interface FindTriggerMessageOptions {
  conversationId: string
  id: string
  sinceTime?: Date
  workspaceId: string
}

export interface FindRichResponseByButtonParams {
  buttonId: string
  contactInboxId: string
  conversationId: string
  messageId?: string
  sinceTime?: Date
  workspaceId: string
}

export interface FindMessageByIdParams {
  /** Read the primary and propagate shard failures for read-after-write callers. */
  consistentRead?: boolean
  // Optional: when supplied, the lookup is scoped to this conversation too,
  // so a message id/createdAt pair belonging to a different conversation in
  // the same workspace returns null instead of leaking across conversations.
  conversationId?: string
  createdAt: Date
  id: string
  workspaceId: string
}

export interface FindManyByRefsParams {
  contactInboxId: string
  conversationId: string
  refs: MessageRef[]
  workspaceId: string
}

export interface FindManyBySourceIdsParams {
  /**
   * For a caller that writes what it does not find: read each shard's primary
   * (a replica may not have a just-stored row yet) and fail when a shard
   * cannot be read, instead of answering without its rows. Either gap would
   * store those messages twice.
   */
  consistentRead?: boolean
  contactInboxIds: string[]
  sinceTime?: Date
  sourceIds: string[]
  workspaceId: string
}

export interface FindThreadAnchorsBySourceIdsParams {
  contactInboxId: string
  sinceTime: Date
  sourceIds: string[]
  workspaceId: string
}

export interface FindEmailParentParams {
  contactInboxId: string
  conversationId: string
  /** Restrict to this message (an explicit reply target) instead of the newest. */
  messageId?: string
  sinceTime: Date
  workspaceId: string
}

export type EmailParentRow = Pick<
  MessageModel,
  "id" | "contactInboxId" | "sourceId" | "contentAttributes" | "createdAt"
>

export interface HardDeleteAllByContactInboxParams {
  contactInboxId: string
  /**
   * The contact's conversations. They only plan the read: their floors skip a
   * database that holds none of them and start the others at the oldest floor.
   * Rows are matched by workspace + contact inbox alone (every message of a
   * contact inbox lives in one of its contact's conversations). Pass `[]` when they are unknown: every database is then read
   * from the beginning of time (still window by window, never one statement).
   * Floors are never deleted here: one left behind is only lower than the rows,
   * while one removed under a conversation another contact inbox still has rows
   * in would hide them.
   */
  conversationIds: string[]
  workspaceId: string
}

export interface MessageSourceChange {
  conversationId: string
  id: string
  sourceChanged?: boolean
}

export interface HardDeleteAllByContactInboxResult {
  attachmentPaths: string[]
  changedConversationIds: string[]
}

export interface ListIncomingTextsByContactInboxParams {
  contactInboxId: string
  /** The contact's conversations: their floors only plan the read (rows match by workspace + contact inbox); `[]` when unknown. */
  conversationIds: string[]
  limit?: number
  /**
   * Optional inclusive lower bound that is part of the question (for example
   * "since the last outgoing message"), never a guess of where history starts.
   */
  sinceTime?: Date
  workspaceId: string
}

export interface FindEarliestContactMessagesParams {
  /** Caps every statement of the read (a backfill must fail, not hang, on a slow database). */
  statementTimeout?: StatementTimeout
  /** The conversations to look up, per workspace; one call may span many workspaces. */
  workspaces: { conversationIds: string[]; workspaceId: string }[]
}

/** The earliest contact-authored message of one conversation, across every message database. */
export type EarliestContactMessage = {
  conversationId: string
  /** Exact UTC microsecond text (`YYYY-MM-DDTHH:MM:SS.UUUUUUZ`) of its `createdAt`: a `Date` would cut the microseconds. */
  createdAtText: string
  workspaceId: string
}

/** A stored message found by source id, with its exact creation time as UTC microsecond text (a `Date` cuts it to milliseconds). */
export type StoredMessageSourceRow = MessageSourceRow & {
  createdAtText: string
}

export type MessageSourceRow = Pick<
  MessageModel,
  "id" | "conversationId" | "contactInboxId" | "sourceId" | "createdAt"
>

export interface BulkPatchContentAttributesParams {
  patches: {
    contactInboxId: string
    overlay: Record<string, unknown>
    sourceId: string
    text?: string | null
  }[]
  sinceTime?: Date
  workspaceId: string
}

export interface FindAttachmentByIdParams {
  id: string
  /**
   * Parent message createdAt. On a sharded deployment it lets the lookup target
   * the shard time-window that holds the row instead of scanning a fixed
   * recent-history range, so attachments older than that range stay reachable.
   * Ignored when sharding is disabled (the single main DB holds every row).
   */
  messageCreatedAt?: Date
  workspaceId: string
}

export type AttachmentLookupRow = Pick<
  AttachmentModel,
  | "id"
  | "messageId"
  | "messageCreatedAt"
  | "sourceId"
  | "originPath"
  | "mimeType"
  | "size"
  | "createdAt"
  | "keepOriginal"
>

export interface UpdateAttachmentParams {
  createdAt: Date
  fields: {
    fileType?: AttachmentModel["fileType"]
    height?: number
    mimeType: string
    originPath: string
    size: number
    width?: number
  }
  id: string
  workspaceId: string
}

export interface DistributedLock {
  runExclusive<T>(params: {
    key: string
    timeoutInSeconds: number
    fn: () => Promise<T>
  }): Promise<T>
}

export interface IMessageRepository {
  bulkCreate(
    messages: CreateMessageInput[],
  ): Promise<{ id: string; sourceId: string | null }[]>

  bulkCreateAttachments(
    attachments: BulkCreateAttachmentInput[],
  ): Promise<{ id: string }[]>

  bulkPatchContentAttributes(
    params: BulkPatchContentAttributesParams,
  ): Promise<void>

  /**
   * Atomically merges `overlay` into one message's `contentAttributes` via a
   * DB-side `jsonb ||` UPDATE, but only while `guardKey` is still absent — a
   * claim, for bookkeeping that must happen once per message. Two workers
   * racing on the same row: exactly one gets the row back, the other `null`.
   * Also `null` when no row matched or every shard update failed, so a `null`
   * always means "not claimed" and the caller must not act on it.
   */
  claimContentAttributes(params: {
    messageId: string
    workspaceId: string
    createdAt: Date
    guardKey: string
    overlay: Record<string, unknown>
  }): Promise<{ id: string } | null>

  /**
   * Atomically clears a failed outgoing message's `sendError` so it can be sent
   * again, only while it is still a failed send that never reached the channel
   * (`sendError IS NOT NULL AND sourceId IS NULL`). Of two concurrent callers
   * exactly one gets the row; the other (and a message that is not resendable)
   * gets `null`, and must not enqueue anything.
   */
  claimForResend(params: {
    id: string
    workspaceId: string
    createdAt: Date
  }): Promise<{ id: string } | null>

  /**
   * Claims a message-quota marker on a comment, atomically: `true` only for the
   * call that set it, `false` when it was already set (or the comment is gone).
   * A storage failure throws, so a caller never takes "could not write" for
   * "already charged".
   */
  claimQuotaMarker(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
    key: MessageQuotaMarkerKey,
  ): Promise<boolean>

  /**
   * Counts the comments the filter matches, stopping at `limit` (`capped` is
   * then true and `count` is only a lower bound). Bounded on purpose: it backs a
   * repair of a counter, not a report.
   */
  countComments(query: {
    filter: CommentListFilter
    limit: number
    workspaceId: string
  }): Promise<{ capped: boolean; count: number }>

  create(message: CreateMessageInput): Promise<MessageModel>

  createOrUpdate(message: CreateMessageInput): Promise<CreateMessageResult>

  createOrUpdateWithAttachments(
    message: CreateMessageInput,
    attachments: Omit<
      CreateAttachmentInput,
      "messageId" | "messageCreatedAt"
    >[],
  ): Promise<{ result: MessageWithAttachments; isNew: boolean }>

  createWithAttachments(
    message: CreateMessageInput,
    attachments: Omit<
      CreateAttachmentInput,
      "messageId" | "messageCreatedAt"
    >[],
  ): Promise<MessageWithAttachments>

  deleteAttachmentsByMessageId(parent: AttachmentParent): Promise<void>

  deleteById(
    id: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<MessageSourceChange[]>

  deleteBySourceId(
    sourceId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<MessageSourceChange[]>

  findAIContextMessages(
    options: FindAIContextMessagesOptions,
  ): Promise<MessageModel[]>

  findAttachmentById(
    params: FindAttachmentByIdParams,
  ): Promise<AttachmentLookupRow | null>

  findById(
    params: FindMessageByIdParams,
  ): Promise<MessageWithAttachments | null>

  findBySourceId(
    sourceId: string,
    conversationId: string,
    workspaceId: string,
    sinceTime?: Date,
  ): Promise<MessageModel | null>

  /**
   * The earliest `senderType = 'contact'` message of each given conversation
   * (deleted or not), the minimum over every message database. The databases
   * are discovered once for every workspace (one registry read) and the floors
   * of every (workspace, conversation) pair are read once per database, then the
   * scans are merged per physical database and age bucket: ONE statement per
   * (database, bucket) for all workspaces, so neither the planning cost nor the
   * round trips grow with the number of workspaces. Every statement runs under
   * `statementTimeout`. A database
   * without trusted floors is read by its own unbounded statement. Databases
   * are read one at a time, oldest registered first. A conversation without
   * such a message has no entry. Reads the primaries; an unavailable database
   * or a cancelled statement fails the call (a caller never takes "could not
   * read" for "no customer message").
   */
  findEarliestContactMessages(
    params: FindEarliestContactMessagesParams,
  ): Promise<EarliestContactMessage[]>

  /**
   * The newest delivered email message (carries a `sourceId` and `email`
   * content attributes) of one contact inbox in a conversation, or the one
   * named by `messageId`. Filters run in SQL before the limit, and reads use
   * shard primaries so a mail persisted a moment ago is visible: a replica
   * miss would reuse a Message-ID. Any unavailable shard throws.
   */
  findEmailParent(params: FindEmailParentParams): Promise<EmailParentRow | null>

  /**
   * The newest `limit` inbound direct-text messages of a conversation created
   * strictly before `before` (and not older than `sinceTime`), newest first.
   * Language context for the translator; served by
   * `Message_conversation_history_idx`.
   */
  findInboundTextBefore(params: {
    workspaceId: string
    conversationId: string
    before: Date
    sinceTime: Date
    limit: number
  }): Promise<TranslationContextMessage[]>

  findLastByConversation(
    conversationId: string,
    options?: FindLastByConversationOptions,
  ): Promise<MessageWithAttachments[]>

  /**
   * The newest message of each listed conversation, with its attachment count,
   * in one statement per message database and age bucket (the full-history
   * lookups apart) plus one batched attachment count per database: the batched form of
   * `findLastByConversation(id, { attachmentCountOnly: true, limit: 1, sinceTime })`
   * with the same filters, order, shard selection and failure handling. Every
   * listed conversation has an entry (`null` when no message matches), so the
   * caller maps by id instead of by position.
   */
  findLastByConversations(
    lookups: LastMessageLookup[],
    options: FindLastByConversationsOptions,
  ): Promise<Map<string, MessageWithAttachments | null>>

  findManyByConversation(
    conversationId: string,
    options: FindManyByConversationOptions,
  ): Promise<MessageModel[]>

  /**
   * @deprecated Legacy id-only queue entries: with no `createdAt` it has to
   * scan every chunk back to `sinceTime`. Use `findManyByRefs`; remove once
   * no legacy entry is left (PR-2c).
   */
  findManyByIds(
    ids: string[],
    contactInboxId: string,
    sinceTime?: Date,
    workspaceId?: string,
  ): Promise<MessageTextWithFileTypes[]>

  /**
   * Reads one contact inbox's messages in a conversation by id, using the refs'
   * `createdAt` only as a time bound (60 s margin, so clock skew or a truncated
   * timestamp still finds the row) that limits the chunks touched. Every
   * readable shard is read.
   * Missing messages are simply absent; a failing shard throws, so an
   * unreadable message is never mistaken for a missing one and the job retries.
   */
  findManyByRefs(
    params: FindManyByRefsParams,
  ): Promise<MessageTextWithFileTypes[]>

  findManyBySourceIds(
    params: FindManyBySourceIdsParams,
  ): Promise<StoredMessageSourceRow[]>
  findManyForIntelligence(
    workspaceId: string,
    refs: MessageRef[],
  ): Promise<
    Pick<
      MessageModel,
      | "id"
      | "conversationId"
      | "createdAt"
      | "senderType"
      | "messageType"
      | "type"
      | "text"
      | "deletedAt"
      | "sendError"
    >[]
  >

  /**
   * Reads messages by `{ id, createdAt }` (the shard key) for translation.
   * Unlike `findManyByIds` it needs no contact inbox or `sinceTime`, and it
   * returns `type`/`contentType`/`deletedAt` so the caller can filter. Always
   * scoped by `workspaceId`. Missing messages are simply absent; a failing
   * shard throws, so an unreadable message is never mistaken for a deleted one.
   */
  findManyForTranslation(
    workspaceId: string,
    refs: MessageRef[],
  ): Promise<MessageForTranslation[]>

  /**
   * One bounded page, newest first, of the bot/system messages that were
   * really sent (`sendError IS NULL`) before the `before` tuple. A failing
   * shard throws: a decision must never rest on partial history.
   */
  findOutgoingBefore(
    params: FindOutgoingBeforeParams,
  ): Promise<OutgoingBotMessage[]>

  findRichResponseByButton(
    params: FindRichResponseByButtonParams,
  ): Promise<RichResponseContentAttributes | null>

  /**
   * Finds email thread anchors from shard primaries so a just-persisted parent
   * is immediately visible. Any unavailable shard fails the whole lookup.
   */
  findThreadAnchorsBySourceIds(
    params: FindThreadAnchorsBySourceIdsParams,
  ): Promise<MessageSourceRow[]>

  findTriggerMessage(
    options: FindTriggerMessageOptions,
  ): Promise<MessageWithAttachments | null>

  hardDeleteAllByContactInbox(
    params: HardDeleteAllByContactInboxParams,
  ): Promise<HardDeleteAllByContactInboxResult>

  /**
   * Permanently removes one message and its attachment rows (no `deletedAt`
   * tombstone — the inbox would render a soft-deleted row as "The message has
   * been deleted."). Returns the ids of the message rows removed. Throws when a
   * shard fails, so the caller never reports a delete that did not happen.
   */
  hardDeleteById(
    parent: AttachmentParent,
  ): Promise<{ id: string; sourceChanged?: boolean }[]>

  /** Whether a message already carries an attachment of this type — lets a
   * retryable pipeline re-run its attach step without duplicating the file. */
  hasAttachmentOfType(
    props: AttachmentParent & {
      fileType: BulkCreateAttachmentInput["fileType"]
    },
  ): Promise<boolean>

  /**
   * Whether the contact inbox received a direct (non-comment) message before
   * `before`, deleted or not, read from the shard primaries so a message
   * stored a moment ago is seen. Any unavailable shard fails the lookup: a
   * caller never takes "could not read" for "no earlier message".
   */
  hasIncomingBefore(params: HasIncomingBeforeParams): Promise<boolean>

  /** The messages of one contact inbox across every message database (no conversation floors). */
  listByContactInbox(
    query: ListContactInboxMessagesQuery,
  ): Promise<PaginatedMessages>

  listByConversation(
    query: ListConversationMessagesQuery,
  ): Promise<PaginatedMessages>

  /**
   * One newest-first keyset page of the comments of a set of conversations
   * (removed comments excluded), for the comments of a post.
   */
  listComments(query: ListCommentsQuery): Promise<PaginatedComments>

  /**
   * The oldest `limit` messages of a contact inbox's direct conversations in a
   * time range that count for a conversation start (not deleted; incoming, or
   * outgoing without a send error), merged across every message database by
   * `(createdAt, id)`. Read from the primaries; an unavailable database fails
   * the read, never "no messages".
   */
  listEligibleDirectMessages(
    params: ListEligibleDirectMessagesParams,
  ): Promise<EligibleDirectMessage[]>

  listIncomingTextsByContactInbox(
    params: ListIncomingTextsByContactInboxParams,
  ): Promise<string[]>

  /**
   * Marks a comment as counted in its post's comment count (a channel whose
   * platform reports no count), atomically: `true` only for the call that set
   * the mark, `false` when it was already set (or the comment is gone). A
   * storage failure throws.
   */
  markCommentCounted(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<boolean>

  /**
   * Marks a comment as counted in its post's phone-number count, atomically:
   * `true` only for the call that set the mark, `false` when it was already set
   * (or the comment is gone). A storage failure throws, so a caller never takes
   * "could not write" for "already counted".
   */
  markPhoneCounted(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<boolean>

  /**
   * Atomically merges `overlay` into `contentAttributes` via a DB-side `jsonb ||`
   * UPDATE, never read-modify-write — two webhooks racing on disjoint keys (e.g.
   * `hasRecording` vs `hasTranscript`) each merge without clobbering the other.
   * Returns the merged `contentAttributes`, or `null` if no row matched.
   */
  mergeContentAttributesBySourceId(
    sourceId: string,
    workspaceId: string,
    overlay: Record<string, unknown>,
  ): Promise<{
    id: string
    contentAttributes: Record<string, unknown> | null
  } | null>

  /**
   * Sets only the given keys of a message's `attributes` with one JSON merge in
   * the database, so a key written concurrently (`phoneCounted`) survives.
   */
  patchMessageAttributes(
    messageId: string,
    workspaceId: string,
    patch: { hidden?: boolean; liked?: boolean },
    createdAt: Date,
  ): Promise<{ id: string } | null>

  /** Takes a claimed message-quota marker back; a storage failure throws. */
  releaseQuotaMarker(
    messageId: string,
    workspaceId: string,
    createdAt: Date,
    key: MessageQuotaMarkerKey,
  ): Promise<void>

  /**
   * Returns how many rows were updated: 0 means no row matched, so callers
   * that just wrote an object for this row must treat it as a failure.
   */
  updateAttachment(params: UpdateAttachmentParams): Promise<number>

  /**
   * Replaces `contentAttributes` wholesale — it is NOT a merge. Callers hold
   * the row already and must spread the attributes they want to keep, or they
   * will drop `postId` and break `{{last_post_id}}`.
   */
  updateContentAttributes(
    messageId: string,
    workspaceId: string,
    contentAttributes: Record<string, unknown>,
    createdAt: Date,
  ): Promise<{ id: string } | null>

  updateContentBySourceId(
    sourceId: string,
    workspaceId: string,
    patch: {
      text?: string | null
      contentAttributes?: Record<string, unknown> | null
    },
  ): Promise<{ id: string } | null>

  updateMessageAttributes(
    messageId: string,
    workspaceId: string,
    attributes: { liked: boolean; hidden: boolean; phoneCounted?: boolean },
    createdAt: Date,
  ): Promise<{ id: string } | null>

  updateMessageText(
    messageId: string,
    workspaceId: string,
    newText: string,
    createdAt: Date,
  ): Promise<MessageSourceChange | null>

  updateSendError(
    id: string,
    sendError: string | null,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ id: string } | null>

  updateSourceId(
    id: string,
    sourceId: string,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ id: string } | null>

  updateSourceIdAndEmail(
    id: string,
    sourceId: string,
    email: Record<string, unknown>,
    workspaceId: string,
    createdAt: Date,
  ): Promise<{ id: string } | null>

  updateTextBySourceId(
    sourceId: string,
    workspaceId: string,
    newText: string,
  ): Promise<MessageSourceChange | null>
}
