import { processStreamingText } from "@chatbotx.io/ai"
import { aiContextService } from "@chatbotx.io/ai/server"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { emit } from "@chatbotx.io/event-bus"
import { createId } from "@chatbotx.io/utils"
import { logger } from "../../../lib/logger"
import { sendMessageAndWait } from "../../utils/message"
import { parseRichResponse } from "../rich-response"
import { executeRichActions } from "../rich-response/action-executor"
import { sendRichMessages } from "../rich-response/message-sender"
import type {
  ReplyAIProvider,
  ReplyByAIExecutionResult,
  ReplyByAIProps,
} from "./replies"
import { buildTrackingContext } from "./tracking-context"

type DirectSendTracker = {
  sent: boolean
  sentText: string
}

type HandleRichAIReplyOptions = {
  buildToolStats: () => ReplyByAIExecutionResult["toolStats"]
  directSendTracker: DirectSendTracker
  modelId: string
  props: ReplyByAIProps
  provider: ReplyAIProvider
  startTime: number
  reportError: (event: { error: unknown }) => Promise<void>
  onDispatch: () => void
  textStream: AsyncIterable<string>
}

export async function handleRichAIReply({
  buildToolStats,
  directSendTracker,
  modelId,
  props,
  provider,
  startTime,
  onDispatch,
  reportError,
  textStream,
}: HandleRichAIReplyOptions): Promise<null | ReplyByAIExecutionResult> {
  const { conversation } = props
  const { fullText } = await processStreamingText(
    textStream,
    async () => {
      // Rich mode buffers the whole response, so partial text is ignored.
    },
    { sendParts: false },
  ).catch(async (streamError) => {
    if (
      isAiPlatformError(streamError) &&
      streamError.reason === "callReplayed"
    ) {
      throw streamError
    }
    await reportError({ error: streamError })
    await emitStreamFailureAnalytics({
      channel: props.contactInbox.channel,
      inboxId: props.contactInbox.inboxId,
      conversationId: conversation.id,
      messageId: props.triggerMessageId,
      modelId,
      provider,
      startTime,
      workspaceId: conversation.workspaceId,
    })
    return { messageCount: 0, fullText: "" }
  })

  if (directSendTracker.sent) {
    if (directSendTracker.sentText) {
      await appendAssistantHistory(props, directSendTracker.sentText)
    }
    return buildSuccessResult({ buildToolStats, modelId, provider })
  }

  const executionId = props.triggerMessageId as string
  const trackingContext = buildTrackingContext({
    conversationId: conversation.id,
    messageId: executionId,
    provider,
    responseType: "ai_agent",
    startTime,
    triggerType: props.trackingTriggerType ?? "rich_response",
    workspaceId: conversation.workspaceId,
  })

  const parseResult = parseRichResponse(fullText)
  if (!parseResult.ok) {
    logger.warn(
      {
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        reason: parseResult.reason,
      },
      "[rich-response] invalid AI rich response",
    )

    if (parseResult.reason === "plain_text" && parseResult.text.trim()) {
      const trimmedText = parseResult.text.trim()
      onDispatch()
      await sendMessageAndWait(conversation.id, trimmedText, trackingContext)
      await appendAssistantHistory(props, trimmedText)
      return buildSuccessResult({ buildToolStats, modelId, provider })
    }

    return null
  }

  const richResponse = parseResult.data
  const flowContextId = createId()
  const context = {
    workspaceId: conversation.workspaceId,
    conversationId: conversation.id,
    contactId: conversation.contactId,
    contactInboxId: props.contactInbox.id,
    inboxId: props.contactInbox.inboxId,
    channel: props.channel,
    executionId,
    flowContextId,
  }

  // A late failure may follow a successful enqueue or action.
  onDispatch()
  const messageResult =
    richResponse.messages.length > 0
      ? await sendRichMessages(richResponse.messages, context, trackingContext)
      : { enqueued: 0, skipped: 0 }
  const actionResult = await executeRichActions(richResponse.actions, context)
  const hasSentMessages = messageResult.enqueued > 0
  const hasExecutedAction = actionResult.executed > 0

  if (!(hasSentMessages || hasExecutedAction)) {
    logger.warn(
      {
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        executionId,
        failedActions: actionResult.failed,
        messageResult,
      },
      "[rich-response] action-only response failed without sending messages",
    )
    return null
  }

  if (!hasSentMessages) {
    await emit("analytics:dashboard", {
      eventType: "message:bot_received",
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      channel: props.contactInbox.channel,
      inboxId: props.contactInbox.inboxId,
      messageId: executionId,
      occurredAt: new Date(),
      hasResponse: true,
      responseType: "ai_agent",
      routeType: "agent",
      result: "success",
      aiProvider: provider,
      metadata: {
        latency: Date.now() - startTime,
        modelId,
        richMode: true,
        actionResult,
        triggerContext: {
          triggerSource: "worker",
          triggerHandler: "replyByAI",
          triggerType: props.trackingTriggerType ?? "rich_response_action_only",
        },
      },
    })
  }

  await appendAssistantHistory(props, fullText)

  return buildSuccessResult({ buildToolStats, modelId, provider })
}

async function appendAssistantHistory(
  props: ReplyByAIProps,
  content: string,
): Promise<void> {
  await aiContextService.appendHistory({
    conversationId: props.conversation.id,
    agentId: props.aiAgent.id,
    newMessages: [
      {
        message: { role: "assistant", content },
        createdAt: Date.now(),
      },
    ],
  })
}

async function emitStreamFailureAnalytics(input: {
  channel: string
  conversationId: string
  inboxId: string
  messageId?: string
  modelId: string
  provider: ReplyAIProvider
  startTime: number
  workspaceId: string
}): Promise<void> {
  if (!input.messageId) {
    return
  }

  await emit("analytics:dashboard", {
    eventType: "message:bot_received",
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    channel: input.channel,
    inboxId: input.inboxId,
    messageId: input.messageId,
    occurredAt: new Date(),
    hasResponse: false,
    responseType: "ai_agent",
    routeType: "agent",
    result: "fallback",
    aiProvider: input.provider,
    metadata: {
      latency: Date.now() - input.startTime,
      fallbackReason: "ai_stream_error",
      modelId: input.modelId,
      richMode: true,
      triggerContext: {
        triggerSource: "worker",
        triggerHandler: "replyByAI",
        triggerType: "rich_response_stream_failed",
      },
    },
  })
}

function buildSuccessResult(input: {
  buildToolStats: () => ReplyByAIExecutionResult["toolStats"]
  modelId: string
  provider: ReplyAIProvider
}): ReplyByAIExecutionResult {
  return {
    responded: true,
    provider: input.provider,
    modelId: input.modelId,
    usedFallbackText: false,
    toolStats: input.buildToolStats(),
  }
}
