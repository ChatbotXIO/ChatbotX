import {
  contactInboxService,
  conversationService,
  messageService,
  workspaceService,
} from "@chatbotx.io/business"
import type {
  ContactInboxModel,
  ConversationModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import {
  voiceCallStartSourceId,
  voiceInboundPayloadSchema,
} from "@chatbotx.io/integration-voice"
import { voiceCallSessionStore } from "@chatbotx.io/redis"
import {
  contentTypes,
  isVoiceCallEndedError,
  messageTypes,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import type { IntegrationJobVoiceCallStarted } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import {
  type ResolvedIntegrationContext,
  resolveIntegrationContextFromContactInbox,
} from "../../services/integrations"
import {
  enqueueDefaultReplyFlow,
  findRunnableDefaultReplyFlow,
} from "./automated-response/default-reply"
import { receiveMessage } from "./received-message"

/** Spoken when the call has no Default Reply flow to run. */
const VOICE_CALL_FALLBACK_TEXT =
  "Sorry, this number is not available right now."

/** Margin before the session's start for the "Incoming call" row lookup, covering clock skew between the session's creator and the row's write time. */
const VOICE_START_LOOKBACK_MS = 60 * 60 * 1000

/**
 * A voice call was answered. Stores the "Incoming call" row (contact,
 * conversation), then runs the workspace's Default Reply flow directly — a
 * call is answered every time, so the activation-frequency throttle and the
 * AI agent / keyword routing are bypassed. With no runnable Default Reply the
 * caller hears {@link VOICE_CALL_FALLBACK_TEXT} and the call is hung up.
 *
 * Before anything is said, the live call session is bound to the
 * conversation so the webhook can see a pending Get User Data question.
 *
 * Idempotent: a redelivered start finds its row already stored (no new
 * message), re-binds the call and, while the call is still live, runs the
 * answer again from the stored row — a retry after a failure between the
 * store and the enqueue must still answer the caller. The flow job id is keyed
 * on the call id, so a flow already enqueued is not enqueued twice.
 */
export async function processVoiceCallStarted(
  data: IntegrationJobVoiceCallStarted["data"],
  isJobRetry = false,
): Promise<void> {
  const payload = voiceInboundPayloadSchema.parse(data.payload)
  if (payload.kind !== "callStarted") {
    logger.warn(
      { kind: payload.kind, inboxId: data.integrationIdentifier },
      "voiceCallStarted: unexpected payload kind, skipping",
    )
    return
  }

  const received = await receiveMessage({ ...data, isJobRetry })
  if (received?.conversation) {
    // The webhook reads the pending question of this conversation (pending
    // window, keypad answers); every reply is sent after this point. Done on a
    // redelivery too, so a retry after a failed bind still binds the call.
    await voiceCallSessionStore.attachConversation(
      payload.callId,
      received.conversation.id,
    )
  }
  if (!received) {
    return
  }
  // This handler is idempotent end to end (a retry re-runs it from the stored
  // row), so a failed recording simply retries the job.
  await received.recordWebhookEvent()
  const { conversation } = received
  const { workspaceId } = conversation
  const message =
    received.message ??
    (await findRedeliveredStartMessage({
      callId: payload.callId,
      conversation,
    }))
  if (!message) {
    return
  }
  const isRedelivery = !received.message

  // A question left pending by an earlier call must not answer this call's
  // input. This is the only place it is settled: settling at the end of a
  // call would race an answer the caller gave just before hanging up (still
  // on its way to the worker). Runs before this call's flow is enqueued, so
  // every question pending now was asked earlier; "now" is the worker's
  // clock, the same clock that stamped the question's askedAt. On a
  // redelivery this call's flow may already have asked a question, so only
  // questions asked before this call's start row are settled.
  // Compare-and-clear on the challenge's ids: a newer question is never
  // cleared. Never throws.
  try {
    await conversationService.settleStepChallengeStartedBefore({
      workspaceId,
      conversationId: conversation.id,
      before: isRedelivery ? message.createdAt : new Date(),
    })
  } catch (err) {
    logger.warn(
      { err, conversationId: conversation.id },
      "voice: could not settle the question left from an ended call",
    )
  }

  const workspace = await workspaceService.findById({ id: workspaceId })
  const flow =
    workspace && workspaceService.isActiveNow(workspace)
      ? await findRunnableDefaultReplyFlow({
          workspaceId,
          defaultReplyFlowId: workspace.defaultReply,
        })
      : null

  if (flow) {
    await enqueueDefaultReplyFlow(
      {
        flowId: flow.id,
        conversationId: conversation.id,
        contactInboxId: message.contactInboxId,
        triggerMessageId: message.id,
        triggerMessageCreatedAt: message.createdAt,
      },
      { jobId: `voice-call-started-${payload.callId}` },
    )
    return
  }

  await speakFallbackAndHangUp({
    conversation,
    contactInboxId: message.contactInboxId,
  })
}

/**
 * The stored "Incoming call" row of a redelivered start, or null when the
 * call is already over (nobody left to answer) or the row cannot be found.
 */
async function findRedeliveredStartMessage(props: {
  callId: string
  conversation: Pick<ConversationModel, "id" | "workspaceId">
}): Promise<Pick<MessageModel, "id" | "contactInboxId" | "createdAt"> | null> {
  const { callId, conversation } = props
  const session = await voiceCallSessionStore.get(callId)
  if (!session || session.hangingUp) {
    return null
  }
  return await messageService.findBySourceId({
    sourceId: voiceCallStartSourceId(callId),
    conversationId: conversation.id,
    workspaceId: conversation.workspaceId,
    sinceTime: new Date(session.startedAt - VOICE_START_LOOKBACK_MS),
  })
}

async function speakFallbackAndHangUp(props: {
  conversation: Pick<ConversationModel, "id" | "workspaceId">
  contactInboxId: string
}): Promise<void> {
  const { conversation } = props
  const contactInbox = await contactInboxService.findByIdForWorkspace({
    id: props.contactInboxId,
    workspaceId: conversation.workspaceId,
  })
  if (!contactInbox) {
    logger.warn(
      {
        workspaceId: conversation.workspaceId,
        contactInboxId: props.contactInboxId,
      },
      "voiceCallStarted: contact inbox not found, cannot answer the call",
    )
    return
  }

  const { integration, ctx } = await resolveIntegrationContextFromContactInbox({
    workspaceId: conversation.workspaceId,
    contactInbox,
  })
  try {
    await sayFallbackThenHangUp(integration, ctx, contactInbox, conversation)
  } catch (error) {
    // The caller hung up first: nobody is left to tell.
    if (!isVoiceCallEndedError(error)) {
      throw error
    }
  }
}

async function sayFallbackThenHangUp(
  integration: ResolvedIntegrationContext["integration"],
  ctx: ResolvedIntegrationContext["ctx"],
  contactInbox: ContactInboxModel,
  conversation: Pick<ConversationModel, "id" | "workspaceId">,
): Promise<void> {
  await integration.runChannelHandler("message", "sendMessage", {
    ctx,
    data: {
      contact: contactInbox,
      message: {
        id: createId(),
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        contentType: contentTypes.enum.text,
        messageType: messageTypes.enum.outgoing,
        text: VOICE_CALL_FALLBACK_TEXT,
      },
    },
  })
  await integration.runChannelHandler("conversation", "hangUpCall", {
    ctx,
    data: { contact: contactInbox },
  })
}
