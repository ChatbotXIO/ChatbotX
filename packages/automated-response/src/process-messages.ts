import {
  createMessageRepository,
  getSafeSinceTime,
  type MessageTextWithFileTypes,
} from "@chatbotx.io/database/repositories"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { distributedStore, simpleQueue } from "@chatbotx.io/redis"
import {
  getKey,
  getRefKey,
  getTakenKey,
  QUEUE_KEY_MIN_TTL_SECONDS,
} from "./constants"
import { dispatchAutomatedResponseReply } from "./dispatch-reply"
import { isKeywordMediaFileType } from "./keyword-match"
import { logger } from "./lib/logger"
import {
  parseQueuedMessageEntries,
  type QueuedMessageEntries,
} from "./queued-message-ref"
import { automatedResponseService } from "./utils"

export type AutomatedResponseProcessResult =
  | { status: "handled" }
  | { status: "noEligibleMessage" }
  | { status: "noMatch" }
  /** Another job read the trigger message with its batch and answered it. */
  | { status: "takenByAnotherJob" }

type QueueKeyProps = { conversationId: string; contactInboxId: string }

export const processPendingMessages = async (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  /** The message the job was queued for. */
  triggerMessageId: string
}): Promise<AutomatedResponseProcessResult> => {
  const keyProps: QueueKeyProps = {
    conversationId: props.conversation.id,
    contactInboxId: props.contactInbox.id,
  }
  // The legacy key (entries left from before writers moved) first: the keys
  // cannot be interleaved by arrival time.
  const queueKeys = [getKey(keyProps), getRefKey(keyProps)]
  const snapshots = await Promise.all(
    queueKeys.map((queueKey) => simpleQueue.getAll(queueKey)),
  )
  const entries = parseQueuedMessageEntries(snapshots.flat())
  if (!entries.orderedIds.includes(props.triggerMessageId)) {
    return await triggerNotQueued(keyProps, props.triggerMessageId)
  }

  // Recorded before the entries are removed, so a removed entry always has
  // its owner on record.
  await distributedStore.merge(
    getTakenKey(keyProps),
    Object.fromEntries(
      entries.orderedIds.map((id) => [id, props.triggerMessageId]),
    ),
    QUEUE_KEY_MIN_TTL_SECONDS,
  )
  const result = await processQueuedEntries(props, entries)
  // Remove exactly the entries read. A message queued meanwhile stays for the
  // job BullMQ runs right after this one (`keepLastIfActive`).
  await Promise.all(
    queueKeys.map((queueKey, index) =>
      simpleQueue.remove(queueKey, snapshots[index] ?? []),
    ),
  )
  return result
}

/**
 * The trigger is gone from the queue. Only a record naming another job proves
 * that job answered it. Without one (removed by a worker of the previous
 * release, or expired after a long backlog), or when this job took it on an
 * earlier attempt, the job goes on as before. Later entries are left to their
 * own jobs.
 */
const triggerNotQueued = async (
  keyProps: QueueKeyProps,
  triggerMessageId: string,
): Promise<AutomatedResponseProcessResult> => {
  const takenBy = (
    await distributedStore.hgetJson<Record<string, string>>(
      getTakenKey(keyProps),
    )
  )?.[triggerMessageId]
  if (takenBy && takenBy !== triggerMessageId) {
    return { status: "takenByAnotherJob" }
  }
  logger.debug(
    { ...keyProps, triggerMessageId },
    "Automated response trigger is no longer queued",
  )
  return { status: "noEligibleMessage" }
}

const processQueuedEntries = async (
  props: { conversation: ConversationModel; contactInbox: ContactInboxModel },
  entries: QueuedMessageEntries,
): Promise<AutomatedResponseProcessResult> => {
  // Text messages, plus image/video/audio-only messages for the attachment
  // keyword conditions.
  const messages = (await findQueuedMessages(props, entries)).filter(
    isKeywordEligibleMessage,
  )
  if (messages.length === 0) {
    logger.debug(props, "No message to process")
    return { status: "noEligibleMessage" }
  }

  return replyByAutomatedResponse({
    conversation: props.conversation,
    contactInbox: props.contactInbox,
    messages,
  })
}

/** Loads the queued messages and returns them in Redis list (arrival) order. */
const findQueuedMessages = async (
  props: { conversation: ConversationModel; contactInbox: ContactInboxModel },
  entries: QueuedMessageEntries,
): Promise<MessageTextWithFileTypes[]> => {
  const { conversation, contactInbox } = props
  const messageRepository = await createMessageRepository()

  const [legacyMessages, refMessages] = await Promise.all([
    entries.legacyIds.length === 0
      ? []
      : messageRepository.findManyByIds(
          entries.legacyIds,
          contactInbox.id,
          getSafeSinceTime(
            contactInbox.lastMessageAt,
            365 * 24 * 60 * 60 * 1000, // 1 year
          ),
          conversation.workspaceId,
        ),
    entries.refs.length === 0
      ? []
      : messageRepository.findManyByRefs({
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
          contactInboxId: contactInbox.id,
          refs: entries.refs,
        }),
  ])

  // Keyed by id alone (ids are globally unique, and findManyByRefs matched
  // id within the conversation and contact inbox). A message queued in both formats is one entry; the
  // Set keeps each id at its first position in the list.
  const messageById = new Map<string, MessageTextWithFileTypes>()
  for (const message of [...legacyMessages, ...refMessages]) {
    messageById.set(message.id, message)
  }

  return [...new Set(entries.orderedIds)].flatMap((id) => {
    const message = messageById.get(id)
    return message ? [message] : []
  })
}

const isKeywordEligibleMessage = (message: MessageTextWithFileTypes) =>
  Boolean(message.text) ||
  message.attachmentFileTypes.some(isKeywordMediaFileType)

const replyByAutomatedResponse = async (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  messages: MessageTextWithFileTypes[]
}): Promise<AutomatedResponseProcessResult> => {
  const { conversation, contactInbox, messages } = props
  const allAutomatedResponses = await automatedResponseService.getAll(
    conversation.workspaceId,
  )
  const inboundAutomatedResponses = allAutomatedResponses.filter(
    (automatedResponse) => automatedResponse.type === "inbound",
  )

  for (const message of messages) {
    const replied = await dispatchAutomatedResponseReply({
      conversation,
      contactInbox,
      messageId: message.id,
      text: message.text ?? "",
      attachmentFileTypes: message.attachmentFileTypes,
      rules: inboundAutomatedResponses,
      triggerType: "contact_message_in",
      startedByContactMessage: true,
    })
    if (replied) {
      return { status: "handled" }
    }
  }

  return { status: "noMatch" }
}
