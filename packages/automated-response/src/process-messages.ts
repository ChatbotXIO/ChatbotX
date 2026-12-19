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
import { findInboundKeywordRules } from "./inbound-keyword-rules"
import { isKeywordMediaFileType, matchesAnyKeywordRule } from "./keyword-match"
import { logger } from "./lib/logger"
import {
  parseQueuedMessageEntries,
  type QueuedMessageEntries,
  queuedEntryMessageId,
} from "./queued-message-ref"

export type AutomatedResponseProcessResult =
  | { status: "handled" }
  | { status: "noEligibleMessage" }
  | { status: "noMatch" }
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
  const inboundAutomatedResponses = await findInboundKeywordRules(
    conversation.workspaceId,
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

/** The customer messages an AI reply covers, beyond the conversation so far. */
export type ReplyMessages = {
  /** Taken by this job: the rest of its batch and the messages claimed now. */
  ownedIds: Set<string>
  /** Still queued: the job BullMQ runs next answers them. */
  queuedIds: Set<string>
}

/**
 * Right before the AI agent reads the conversation, takes the messages queued
 * since the batch was read, so one reply answers them all, as when they come
 * within the delay. They are recorded as taken by the trigger, as a batch is,
 * so their jobs stop. Taking stops at the first message a Keyword answers:
 * it and every later one stay queued for the next job, whose trigger is the
 * last of them.
 */
export const claimQueuedMessagesForReply = async (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  /** The message the job was queued for. */
  triggerMessageId: string
}): Promise<ReplyMessages> => {
  const keyProps: QueueKeyProps = {
    conversationId: props.conversation.id,
    contactInboxId: props.contactInbox.id,
  }
  const takenKey = getTakenKey(keyProps)
  const queueKeys = getQueueKeys(keyProps)
  const [snapshots, taken] = await Promise.all([
    readQueues(queueKeys),
    distributedStore.hgetJson<Record<string, string>>(takenKey),
  ])
  const takenEarlier = Object.entries(taken ?? {}).flatMap(([id, by]) =>
    by === props.triggerMessageId ? [id] : [],
  )
  const entries = parseQueuedMessageEntries(snapshots.flat())
  if (entries.orderedIds.length === 0) {
    return { ownedIds: new Set(takenEarlier), queuedIds: new Set() }
  }

  const firstKeywordAt = await findFirstKeywordMessageAt(props, entries)
  const claimedIds = entries.orderedIds.slice(
    0,
    firstKeywordAt === -1 ? undefined : firstKeywordAt,
  )
  if (claimedIds.length > 0) {
    await claimEntries({
      queueKeys,
      snapshots,
      takenKey,
      claimedIds: new Set(claimedIds),
      triggerMessageId: props.triggerMessageId,
    })
  }
  return {
    ownedIds: new Set([...takenEarlier, ...claimedIds]),
    queuedIds: new Set(entries.orderedIds.slice(claimedIds.length)),
  }
}

/** Records the messages as taken by the trigger, then removes their entries. */
const claimEntries = async (props: {
  queueKeys: string[]
  snapshots: unknown[][]
  takenKey: string
  claimedIds: Set<string>
  triggerMessageId: string
}): Promise<void> => {
  await distributedStore.merge(
    props.takenKey,
    Object.fromEntries(
      [...props.claimedIds].map((id) => [id, props.triggerMessageId]),
    ),
    QUEUE_KEY_MIN_TTL_SECONDS,
  )
  await Promise.all(
    props.queueKeys.map((queueKey, index) =>
      simpleQueue.remove(
        queueKey,
        (props.snapshots[index] ?? []).filter((value) => {
          const id = queuedEntryMessageId(value)
          return id !== undefined && props.claimedIds.has(id)
        }),
      ),
    ),
  )
}

/** Position of the first queued message a Keyword answers, or -1. */
const findFirstKeywordMessageAt = async (
  props: { conversation: ConversationModel; contactInbox: ContactInboxModel },
  entries: QueuedMessageEntries,
): Promise<number> => {
  const [messages, rules] = await Promise.all([
    findQueuedMessages(props, entries),
    findInboundKeywordRules(props.conversation.workspaceId),
  ])
  const keywordIds = new Set(
    messages
      .filter(
        (message) =>
          isKeywordEligibleMessage(message) &&
          matchesAnyKeywordRule(message, rules),
      )
      .map((message) => message.id),
  )
  return entries.orderedIds.findIndex((id) => keywordIds.has(id))
}
