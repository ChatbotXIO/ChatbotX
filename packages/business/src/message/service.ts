import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { type MessageType, messageTypes } from "@chatbotx.io/database/partials"
import {
  type AttachmentParent,
  type BulkCreateAttachmentInput,
  type CreateAttachmentInput,
  type CreateMessageInput,
  createMessageRepository,
  type FindMessageByIdParams,
  type FindOutgoingBeforeParams,
  type HardDeleteAllByContactInboxParams,
  type HasIncomingBeforeParams,
  type ListIncomingTextsByContactInboxParams,
  type MessageQuotaMarkerKey,
  type MessageWithAttachments,
  messageTranslationRepository,
  type OutgoingBotMessage,
} from "@chatbotx.io/database/repositories"
import type {
  ConversationModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import { withCache } from "@chatbotx.io/redis"
import { withTimeout } from "@chatbotx.io/utils"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { enqueueIntelligenceSourceReview } from "@chatbotx.io/worker-config"
import { BaseService } from "../base.service"
import { intelligenceActivation } from "../conversation-intelligence/activation"
import {
  ChatbotXException,
  reviewMessageNotModeratableException,
} from "../errors"
import { logger } from "../logger"
import { reviewModerationDecision } from "../review/moderation-policy"
import { reviewService } from "../review/service"
import { inboxTranslationSettingsService } from "../translation/settings-service"
import { assertManualSendWindowOpen } from "./assert-manual-send-window-open"
import { createAttachmentUpload } from "./attachment-upload"
import { createOutgoing } from "./create-outgoing"
import {
  findByIdWithUrls,
  findForContact,
  listForConversation,
  withResolvedAttachmentUrls,
} from "./list-for-conversation"
import { resendOutgoing } from "./resend-outgoing"

type FindByProps = {
  conversationId: string
  messageType?: MessageType
  workspaceId: string
}

type MessageWrite = {
  workspaceId: string
  tx?: DatabaseClient
  afterCommit?: (callback: () => Promise<void>) => void
}

async function reviewSources(
  { workspaceId, tx, afterCommit }: MessageWrite,
  changes: { conversationId: string; sourceChanged?: boolean }[],
) {
  const ids = [
    ...new Set(
      changes
        .filter((row) => row.sourceChanged !== false && row.conversationId)
        .map((row) => row.conversationId),
    ),
  ]
  if (!ids.length) {
    return
  }
  const enqueue = async () => {
    // Disabled workspaces can still have history. Skip only never-enabled ones.
    if (!(await intelligenceActivation(workspaceId)).enabledAt) {
      return
    }
    for (let offset = 0; offset < ids.length; offset += 25) {
      await Promise.all(
        ids
          .slice(offset, offset + 25)
          .map((conversationId) =>
            enqueueIntelligenceSourceReview({ workspaceId, conversationId }),
          ),
      )
    }
  }
  const notify = async () => {
    try {
      await withTimeout(enqueue(), 250)
    } catch {
      logger.warn(
        { workspaceId, conversations: ids.length },
        "Insights source review enqueue failed, awaiting storage scan",
      )
    }
  }
  if (tx && tx !== db) {
    afterCommit?.(notify)
  } else {
    await notify()
  }
}

class MessageService extends BaseService {
  assertManualSendWindowOpen = assertManualSendWindowOpen
  createOutgoing = createOutgoing
  createAttachmentUpload = createAttachmentUpload
  resendOutgoing = resendOutgoing
  listForConversation = listForConversation
  findForContact = findForContact
  findByIdWithUrls = findByIdWithUrls
  withResolvedAttachmentUrls = withResolvedAttachmentUrls
  protected readonly cachePrefix: string = "messages"

  async findManyForIntelligence(
    workspaceId: string,
    refs: { id: string; createdAt: Date }[],
  ) {
    const repo = await createMessageRepository()
    return repo.findManyForIntelligence(workspaceId, refs)
  }

  async findByUncached(props: {
    tx?: DatabaseClient
    sinceTime: Date
    where: FindByProps
  }): Promise<MessageModel | undefined> {
    const { tx = db, where, sinceTime } = props
    const repo = await createMessageRepository(tx)
    let messageTypesFilter: MessageType[] | undefined
    if (where.messageType) {
      messageTypesFilter = [where.messageType]
    }

    const messages = await repo.findLastByConversation(where.conversationId, {
      messageTypes: messageTypesFilter,
      limit: 1,
      sinceTime,
      workspaceId: where.workspaceId,
    })
    return messages[0]
  }

  async findBy(props: {
    tx?: DatabaseClient
    sinceTime: Date
    where: FindByProps
    ttlInSeconds?: number
  }): Promise<MessageModel | undefined> {
    const cacheKey = `${this.cachePrefix}:${JSON.stringify(props.where)}`

    return await withCache(
      cacheKey,
      async () => await this.findByUncached(props),
      {
        dynamicTags: (result) => {
          if (result) {
            return [`tags:${this.cachePrefix}:${result.id}`]
          }
        },
        ttl: props.ttlInSeconds,
      },
    )
  }

  findLatestIncomingMessage(props: {
    conversationId: string
    sinceTime: Date
    workspaceId: string
  }): Promise<MessageModel | undefined> {
    return this.findBy({
      where: {
        conversationId: props.conversationId,
        messageType: messageTypes.enum.incoming,
        workspaceId: props.workspaceId,
      },
      sinceTime: props.sinceTime,
      ttlInSeconds: 2 * 60,
    })
  }

  async findLatestIncomingMessageWithAttachments(props: {
    tx?: DatabaseClient
    conversationId: string
    sinceTime: Date
    workspaceId: string
  }): Promise<MessageWithAttachments | undefined> {
    const { tx = db, conversationId, sinceTime, workspaceId } = props
    const repo = await createMessageRepository(tx)
    const messages = await repo.findLastByConversation(conversationId, {
      messageTypes: [messageTypes.enum.incoming],
      limit: 1,
      requireCompleteResults: true,
      sinceTime,
      withAttachments: true,
      workspaceId,
    })
    return messages[0]
  }

  /**
   * The comment moderation entry points refuse what the provider owns in a
   * review conversation. The review message itself (the incoming comment whose
   * `sourceId` is the review's key) can be neither edited, deleted, liked nor
   * hidden; what people wrote under the review can be deleted, liked and hidden
   * but not edited; our own replies can be edited and deleted but not liked or
   * hidden. The worker's last line (`checkReviewChatJob`) refuses the same.
   */
  async assertModeratable(props: {
    conversation: Pick<ConversationModel, "sourceId" | "workspaceId">
    message: Pick<MessageModel, "messageType" | "sourceId">
    operation: "delete" | "edit" | "changeState"
  }): Promise<void> {
    const { conversation, message, operation } = props
    if (conversationKindOfSource(conversation.sourceId) !== "review") {
      return
    }
    const decision = reviewModerationDecision({
      operation,
      messageType: message.messageType,
    })
    if (decision.outcome === "allow") {
      return
    }
    if (decision.outcome === "refuse") {
      throw reviewMessageNotModeratableException()
    }
    const review = await reviewService.findForConversationSource({
      workspaceId: conversation.workspaceId,
      sourceId: conversation.sourceId,
    })
    // A missing review cannot tell its message from a comment: refuse.
    if (!review || message.sourceId === review.providerReviewKey) {
      throw reviewMessageNotModeratableException()
    }
  }

  async findById(props: {
    tx?: DatabaseClient
    id: string
    createdAt: Date
    workspaceId: string
  }): Promise<MessageModel | null> {
    const { tx = db, id, createdAt, workspaceId } = props
    const repo = await createMessageRepository(tx)
    return await repo.findById({
      id,
      createdAt,
      workspaceId,
    })
  }

  async findWithAttachments(
    props: FindMessageByIdParams & { tx?: DatabaseClient },
  ): Promise<MessageWithAttachments | null> {
    const { tx = db, ...params } = props
    const repo = await createMessageRepository(tx)
    return await repo.findById(params)
  }

  async stampIntelligenceAcceptance(
    message: Pick<MessageModel, "workspaceId" | "createdAt" | "id">,
    acceptedAt: Date,
  ) {
    const repo = await createMessageRepository()
    await repo.claimContentAttributes({
      messageId: message.id,
      workspaceId: message.workspaceId,
      createdAt: message.createdAt,
      guardKey: "_conversationIntelligence",
      overlay: {
        _conversationIntelligence: {
          acceptedAt: acceptedAt.toISOString(),
          sourceSentAt: null,
          origin: "live",
        },
      },
    })
    // A missed claim can mean either an earlier send or a failed shard write.
    const stored = await repo.findById({
      id: message.id,
      workspaceId: message.workspaceId,
      createdAt: message.createdAt,
      consistentRead: true,
    })
    if (
      stored &&
      !stored.deletedAt &&
      !stored.contentAttributes?._conversationIntelligence
    ) {
      throw new Error(
        "Conversation intelligence send stamp missing after claim",
      )
    }
    return stored
  }

  async create(
    props: CreateMessageInput & { tx?: DatabaseClient },
  ): Promise<MessageModel> {
    const { tx = db, ...message } = props
    const repo = await createMessageRepository(tx)
    return await repo.create(message)
  }

  async createWithAttachments(props: {
    attachments: Omit<CreateAttachmentInput, "messageCreatedAt" | "messageId">[]
    message: CreateMessageInput
    tx?: DatabaseClient
  }): Promise<MessageWithAttachments> {
    const { tx = db, message, attachments } = props
    const repo = await createMessageRepository(tx)
    return await repo.createWithAttachments(message, attachments)
  }

  async delete(
    props: FindMessageByIdParams & MessageWrite & { sourceId?: string },
  ): Promise<{ id: string }[]> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    const deleted = props.sourceId
      ? await repo.deleteBySourceId(
          props.sourceId,
          props.workspaceId,
          props.createdAt,
        )
      : await repo.deleteById(props.id, props.workspaceId, props.createdAt)
    await this.deleteTranslations(props.workspaceId, [
      props.id,
      ...deleted.map((row) => row.id),
    ])
    await reviewSources(props, deleted)
    return deleted.map(({ id, conversationId }) =>
      props.sourceId && conversationId ? { id, conversationId } : { id },
    )
  }

  /**
   * Permanently removes one message and its attachment rows. Unlike
   * {@link MessageService.delete} it leaves no tombstone, so the inbox does not
   * render "The message has been deleted." in its place. Used for an outgoing
   * message whose send failed for good and is not one a workspace member sent
   * from the Inbox (see `settleFailedOutgoingMessage` in the worker).
   */
  async hardDelete(
    props: AttachmentParent & MessageWrite,
  ): Promise<{ id: string }[]> {
    const { tx = db, afterCommit: _afterCommit, ...parent } = props
    const repo = await createMessageRepository(tx)
    const deleted = await repo.hardDeleteById(parent)
    await this.deleteTranslations(props.workspaceId, [
      props.id,
      ...deleted.map((row) => row.id),
    ])
    await reviewSources(
      props,
      deleted.map((row) => ({ ...row, conversationId: props.conversationId })),
    )
    return deleted.map(({ id }) => ({ id }))
  }

  /**
   * `MessageTranslation` has no FK to the sharded `Message`, so a deleted
   * message's translation row (for an outbound one, the sentence the agent
   * typed) is removed here, after the message write: the two live in different
   * databases and cannot share a transaction. Skipped, with no query, for a
   * workspace that never turned translation on.
   *
   * Best effort: the message is already deleted, so a failure here is logged
   * and never fails the delete (its caller would skip the realtime event and
   * report an error for a delete that happened). A row left behind belongs to
   * a deleted message (the Inbox shows none for it) and goes with its
   * conversation or workspace.
   */
  private async deleteTranslations(
    workspaceId: string,
    messageIds: string[],
  ): Promise<void> {
    try {
      if (
        !(await inboxTranslationSettingsService.hasEverBeenEnabled(workspaceId))
      ) {
        return
      }
      await messageTranslationRepository.deleteByMessageIds(workspaceId, [
        ...new Set(messageIds),
      ])
    } catch (err) {
      logger.warn(
        { err, workspaceId, messageIds },
        "Failed to delete the translations of deleted messages",
      )
    }
  }

  /**
   * Replaces the text of the message a channel identifies by its own id
   * (`sourceId`), within the caller's workspace. Returns where the message is,
   * or `null` when none has that id (it may not be stored yet).
   */
  async updateTextBySourceId(
    props: MessageWrite & {
      sourceId: string
      text: string
    },
  ): Promise<{ conversationId: string; id: string } | null> {
    const repo = await createMessageRepository(props.tx)
    const updated = await repo.updateTextBySourceId(
      props.sourceId,
      props.workspaceId,
      props.text,
    )
    if (!updated) {
      return null
    }
    await reviewSources(props, [updated])
    return { id: updated.id, conversationId: updated.conversationId }
  }

  /**
   * Soft-deletes the message a channel identifies by its own id (`sourceId`),
   * within the caller's workspace. `createdAtHint` only routes the sharded
   * lookup; the repository falls back to every shard when it misses.
   */
  async deleteBySourceId(
    props: MessageWrite & {
      sourceId: string
      createdAtHint: Date
    },
  ): Promise<{ conversationId: string; id: string }[]> {
    const repo = await createMessageRepository(props.tx)
    const deleted = await repo.deleteBySourceId(
      props.sourceId,
      props.workspaceId,
      props.createdAtHint,
    )
    await reviewSources(props, deleted)
    return deleted.map(({ id, conversationId }) => ({ id, conversationId }))
  }

  async updateText(
    props: MessageWrite & {
      createdAt: Date
      id: string
      text: string
    },
  ): Promise<{ conversationId: string; id: string } | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    const updated = await repo.updateMessageText(
      props.id,
      props.workspaceId,
      props.text,
      props.createdAt,
    )
    if (!updated) {
      return null
    }
    await reviewSources(props, [updated])
    return { id: updated.id, conversationId: updated.conversationId }
  }

  async edit(
    props: MessageWrite & {
      attachments: Omit<
        BulkCreateAttachmentInput,
        "messageCreatedAt" | "messageId"
      >[]
      createdAt: Date
      id: string
      replaceAttachments: boolean
      text: string
    },
  ): Promise<{ conversationId: string; id: string }> {
    const callbacks: Array<() => Promise<void>> = []
    const editMessage = async (tx: DatabaseClient) => {
      const updated = await this.updateText({
        ...props,
        tx,
        afterCommit: props.tx
          ? props.afterCommit
          : (callback) => callbacks.push(callback),
      })
      if (!updated) {
        throw new ChatbotXException("Message not found")
      }
      if (props.replaceAttachments) {
        await this.replaceAttachments({
          ...props,
          conversationId: updated.conversationId,
          tx,
        })
      }
      return updated
    }
    if (props.tx) {
      return await editMessage(props.tx)
    }
    const updated = await db.transaction(editMessage)
    for (const callback of callbacks) {
      await callback()
    }
    return updated
  }

  async replaceAttachments(props: {
    attachments: Omit<
      BulkCreateAttachmentInput,
      "messageCreatedAt" | "messageId"
    >[]
    conversationId: string
    createdAt: Date
    id: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    await repo.deleteAttachmentsByMessageId({
      id: props.id,
      workspaceId: props.workspaceId,
      conversationId: props.conversationId,
      createdAt: props.createdAt,
    })
    if (props.attachments.length > 0) {
      await repo.bulkCreateAttachments(
        props.attachments.map((attachment) => ({
          ...attachment,
          messageCreatedAt: props.createdAt,
          messageId: props.id,
        })),
      )
    }
  }

  async updateSourceId(props: {
    createdAt: Date
    id: string
    sourceId: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ id: string } | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    return await repo.updateSourceId(
      props.id,
      props.sourceId,
      props.workspaceId,
      props.createdAt,
    )
  }

  async updateSourceIdAndEmail(props: {
    createdAt: Date
    id: string
    sourceId: string
    email: Record<string, unknown>
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ id: string } | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    return await repo.updateSourceIdAndEmail(
      props.id,
      props.sourceId,
      props.email,
      props.workspaceId,
      props.createdAt,
    )
  }

  async updateSendError(props: {
    createdAt: Date
    id: string
    sendError: string | null
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ id: string } | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    return await repo.updateSendError(
      props.id,
      props.sendError,
      props.workspaceId,
      props.createdAt,
    )
  }

  async createOrUpdate(
    props: CreateMessageInput & { tx?: DatabaseClient },
  ): Promise<{ isNew: boolean; message: MessageModel }> {
    const { tx = db, ...message } = props
    const repo = await createMessageRepository(tx)
    return await repo.createOrUpdate(message)
  }

  async findBySourceId(props: {
    conversationId: string
    sinceTime?: Date
    sourceId: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<MessageModel | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    return await repo.findBySourceId(
      props.sourceId,
      props.conversationId,
      props.workspaceId,
      props.sinceTime,
    )
  }

  async mergeContentAttributesBySourceId(props: {
    overlay: Record<string, unknown>
    sourceId: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{
    id: string
    contentAttributes: Record<string, unknown> | null
  } | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    return await repo.mergeContentAttributesBySourceId(
      props.sourceId,
      props.workspaceId,
      props.overlay,
    )
  }

  async updateContentBySourceId(props: {
    patch: {
      contentAttributes?: Record<string, unknown> | null
      text?: string | null
    }
    sourceId: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ id: string } | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    return await repo.updateContentBySourceId(
      props.sourceId,
      props.workspaceId,
      props.patch,
    )
  }

  /**
   * Marks a comment as counted in its post's comment count; `true` only for the
   * call that set the mark. Throws on a storage failure.
   */
  async markCommentCounted(props: {
    createdAt: Date
    id: string
    workspaceId: string
  }): Promise<boolean> {
    const repo = await createMessageRepository()
    return await repo.markCommentCounted(
      props.id,
      props.workspaceId,
      props.createdAt,
    )
  }

  /**
   * Marks a comment as counted in its post's phone-number count; `true` only
   * for the call that set the mark. Throws on a storage failure.
   */
  async markPhoneCounted(props: {
    createdAt: Date
    id: string
    workspaceId: string
  }): Promise<boolean> {
    const repo = await createMessageRepository()
    return await repo.markPhoneCounted(
      props.id,
      props.workspaceId,
      props.createdAt,
    )
  }

  /**
   * Claims the marker that says a message-quota charge was taken for this
   * comment; `true` only for the call that set it. Throws on a storage failure.
   */
  async claimQuotaMarker(props: {
    createdAt: Date
    id: string
    key: MessageQuotaMarkerKey
    workspaceId: string
  }): Promise<boolean> {
    const repo = await createMessageRepository()
    return await repo.claimQuotaMarker(
      props.id,
      props.workspaceId,
      props.createdAt,
      props.key,
    )
  }

  /** Takes a claimed quota marker back after its charge failed. Throws on a storage failure. */
  async releaseQuotaMarker(props: {
    createdAt: Date
    id: string
    key: MessageQuotaMarkerKey
    workspaceId: string
  }): Promise<void> {
    const repo = await createMessageRepository()
    await repo.releaseQuotaMarker(
      props.id,
      props.workspaceId,
      props.createdAt,
      props.key,
    )
  }

  /**
   * Sets only the given keys of a message's attributes with one JSON merge in
   * the database. A concurrent write to another key (`phoneCounted`) survives,
   * which a read-modify-write of the whole object would lose.
   */
  async patchAttributes(props: {
    createdAt: Date
    id: string
    patch: { hidden?: boolean; liked?: boolean }
    workspaceId: string
  }): Promise<{ id: string } | null> {
    const repo = await createMessageRepository()
    return await repo.patchMessageAttributes(
      props.id,
      props.workspaceId,
      props.patch,
      props.createdAt,
    )
  }

  async updateAttributes(props: {
    attributes: { hidden: boolean; liked: boolean; phoneCounted?: boolean }
    createdAt: Date
    id: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ id: string } | null> {
    const { tx = db } = props
    const repo = await createMessageRepository(tx)
    return await repo.updateMessageAttributes(
      props.id,
      props.workspaceId,
      props.attributes,
      props.createdAt,
    )
  }

  async listLastMessages(props: {
    tx?: DatabaseClient
    conversationId: string
    limit: number
    sinceTime: Date
    workspaceId: string
  }): Promise<MessageModel[]> {
    const { tx = db, conversationId, limit, sinceTime, workspaceId } = props
    const repo = await createMessageRepository(tx)
    const messages = await repo.findLastByConversation(conversationId, {
      messageTypes: [messageTypes.enum.incoming, messageTypes.enum.outgoing],
      limit,
      sinceTime,
      workspaceId,
    })
    return [...messages].reverse()
  }

  /** One bounded page of sent bot/system messages older than `before`, newest first. */
  async listOutgoingBefore(
    props: FindOutgoingBeforeParams & { tx?: DatabaseClient },
  ): Promise<OutgoingBotMessage[]> {
    const { tx = db, ...params } = props
    const repo = await createMessageRepository(tx)
    return await repo.findOutgoingBefore(params)
  }

  async listIncomingTextsByContactInbox(
    props: ListIncomingTextsByContactInboxParams & { tx?: DatabaseClient },
  ): Promise<string[]> {
    const { tx = db, ...params } = props
    const repo = await createMessageRepository(tx)
    return await repo.listIncomingTextsByContactInbox(params)
  }

  /**
   * Whether the contact inbox received a direct message before this one, in
   * arrival order `(createdAt, id)`. Read from the primaries: the answer to
   * "is this the first message" must hold on a job retry too.
   */
  async hasIncomingBefore(
    props: Omit<HasIncomingBeforeParams, "before"> & {
      before: { createdAt: Date; id: string }
    },
  ): Promise<boolean> {
    const { before, ...rest } = props
    const repo = await createMessageRepository()
    return await repo.hasIncomingBefore({
      ...rest,
      before: { createdAt: before.createdAt.toISOString(), id: before.id },
    })
  }

  async hardDeleteAllByContactInbox(
    props: HardDeleteAllByContactInboxParams & MessageWrite,
  ): Promise<{ attachmentPaths: string[] }> {
    const { tx = db, afterCommit: _afterCommit, ...params } = props
    const repo = await createMessageRepository(tx)
    const { attachmentPaths, changedConversationIds = [] } =
      await repo.hardDeleteAllByContactInbox(params)
    await reviewSources(
      props,
      changedConversationIds.map((conversationId) => ({ conversationId })),
    )
    return { attachmentPaths }
  }
}

export const messageService = new MessageService()
