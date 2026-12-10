import {
  createMessageRepository,
  getSafeSinceTime,
  type MessageTextWithFileTypes,
} from "@chatbotx.io/database/repositories"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { simpleQueue } from "@chatbotx.io/redis"
import { getKey, getRefKey } from "./constants"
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

export const processPendingMessages = async (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
}): Promise<AutomatedResponseProcessResult> => {
  const result = await getMessagesFromStoreAndProcess(props)

  // Clear both queues after processing
  await Promise.all(
    getQueueKeys(props).map((queueKey) => simpleQueue.clear(queueKey)),
  )

  return result
}

/** The id-only key (still written by pods on the old build) and the ref key. */
const getQueueKeys = (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
}): [string, string] => {
  const keyProps = {
    conversationId: props.conversation.id,
    contactInboxId: props.contactInbox.id,
  }
  return [getKey(keyProps), getRefKey(keyProps)]
}

const getMessagesFromStoreAndProcess = async (props: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
}): Promise<AutomatedResponseProcessResult> => {
  // Entries of both keys parse alike (either format is accepted in either
  // key). The keys cannot be interleaved by arrival time, so the legacy key
  // comes first.
  const queued = await Promise.all(
    getQueueKeys(props).map((queueKey) => simpleQueue.getAll(queueKey)),
  )
  const entries = parseQueuedMessageEntries(queued.flat())
  if (entries.orderedIds.length === 0) {
    logger.debug(props, "Automated response queue is empty")
    return { status: "noEligibleMessage" }
  }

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
