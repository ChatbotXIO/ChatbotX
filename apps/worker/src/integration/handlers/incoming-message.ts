import type { IntegrationJobReceiveMessage } from "@chatbotx.io/worker-config"
import { dispatchStoryAutomation } from "../story-automation-dispatch"
import { receiveMessage } from "./received-message"
import { routeIncomingInput } from "./route-incoming-input"
import { recordWhatsappCallPermissionReply } from "./whatsapp-call-permission-reply"

/**
 * Ingests one channel message and routes it to the automation that answers it.
 * Shared by `incomingMessage` (a customer's message, `integration` queue) and
 * `incomingMessageEcho` (a message the account itself sent, `low` queue): both
 * are stored, and an echo simply never matches the contact-input rules below.
 */
export async function processIncomingMessage(
  data: IntegrationJobReceiveMessage["data"],
  isJobRetry = false,
): Promise<void> {
  const received = await receiveMessage({ ...data, isJobRetry })
  if (!received) {
    return
  }
  await routeReceivedMessage(received)
  // The last step, after every early return of the routing: see
  // `recordConversionOccurrences`.
  await received.recordConversionOccurrences()
  await received.recordWebhookEvent()
}

async function routeReceivedMessage(
  received: NonNullable<Awaited<ReturnType<typeof receiveMessage>>>,
): Promise<void> {
  const {
    message,
    postbackAction,
    quickReplyAction,
    conversation,
    channelType,
    inboxId,
    inboxChannel,
    suppressAutomation,
    stepInputSkipHandled,
    welcomeFlowStarted,
  } = received

  if (!message) {
    return
  }

  const isNotPostbackOrQuickReply = !(postbackAction || quickReplyAction)

  // A call-permission answer is account state, recorded for
  // standby deliveries too; it never reaches automation.
  if (
    isNotPostbackOrQuickReply &&
    (await recordWhatsappCallPermissionReply({
      workspaceId: conversation.workspaceId,
      message,
    }))
  ) {
    return
  }

  // Standby deliveries (another responder owns the thread) are
  // stored only: no story-reply, routing or fallback analytics.
  if (suppressAutomation) {
    return
  }

  // A Skip tap was enqueued as its own resolution; its text must not
  // also be routed to the pending challenge as a typed reply.
  if (stepInputSkipHandled) {
    return
  }

  // The TikTok welcome flow answers a contact's first message; Keywords and
  // Default Reply must not answer it as well.
  if (welcomeFlowStarted) {
    return
  }

  const isFromContact =
    isNotPostbackOrQuickReply && message.senderType === "contact"

  if (
    isFromContact &&
    (await dispatchStoryAutomation({
      message,
      conversation,
      channelType,
    }))
  ) {
    return
  }

  await routeIncomingInput({
    conversation,
    message,
    inboxChannel,
    inboxId,
    isFromContact,
    isNotPostbackOrQuickReply,
  })
}
