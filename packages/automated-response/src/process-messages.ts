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
  type QueueKeyProps,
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
  /**
   * No Keyword answered. `batchEnd` is the `createdAt` of the newest message
   * the job read: a reply covers the conversation up to it, since a later
   * message is still queued for the job BullMQ runs after this one.
   */
  | { status: "noMatch"; batchEnd: Date }
  /** Another job read the trigger message with its batch and answered it. */
  | { status: "takenByAnotherJob" }

// The legacy key (entries left from before writers moved) first: the keys
// cannot be interleaved by arrival time.
const getQueueKeys = (keyProps: QueueKeyProps): string[] => [
  getKey(keyProps),
  getRefKey(keyProps),
]

const readQueues = (queueKeys: string[]): Promise<unknown[][]> =>
  Promise.all(queueKeys.map((queueKey) => simpleQueue.getAll(queueKey)))

/**
 * The messages still queued for a job of their own. A reply being built now
 * must not answer them: the job BullMQ runs next does.
 */
export const findQueuedMessageIds = async (
  keyProps: QueueKeyProps,
): Promise<Set<string>> => {
  const snapshots = await readQueues(getQueueKeys(keyProps))
  return new Set(parseQueuedMessageEntries(snapshots.flat()).orderedIds)
}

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
  const queueKeys = getQueueKeys(keyProps)
  const snapshots = await readQueues(queueKeys)
  const entries = parseQueuedMessageEntries(snapshots.flat())
  if (!entries.orderedIds.includes(props.triggerMessageId)) {
    return await triggerNotQueued(keyProps, props.triggerMessageId)
  }

  // The other messages of the batch may still have a job of their own: record
  // who answers them, before their entries are removed. A one-message batch
  // (the common case) writes nothing.
  const otherIds = entries.orderedIds.filter(
    (id) => id !== props.triggerMessageId,
  )
  if (otherIds.length > 0) {
    await distributedStore.merge(
      getTakenKey(keyProps),
      Object.fromEntries(otherIds.map((id) => [id, props.triggerMessageId])),
      QUEUE_KEY_MIN_TTL_SECONDS,
    )
  }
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
 * The trigger is gone from the queue. Only a record proves another job read it
 * with its batch and answered it. Without one (this job's own earlier attempt
 * took it, a worker of the previous release cleared the list, or the entry
 * expired after a long backlog) the job goes on as before. Later entries are
 * left to their own jobs.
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
  if (takenBy) {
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
  const queuedMessages = await findQueuedMessages(props, entries)
  const messages = queuedMessages.filter(isKeywordEligibleMessage)
  if (messages.length === 0) {
    logger.debug(props, "No message to process")
    return { status: "noEligibleMessage" }
  }

  const replied = await replyByAutomatedResponse({
    conversation: props.conversation,
    contactInbox: props.contactInbox,
    messages,
  })
  if (replied) {
    return { status: "handled" }
  }
  const batchEnd = Math.max(
    ...queuedMessages.map((message) => message.createdAt.getTime()),
  )
  return { status: "noMatch", batchEnd: new Date(batchEnd) }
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
}): Promise<boolean> => {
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
      return true
    }
  }

  return false
}
