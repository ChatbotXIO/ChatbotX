import {
  contactInboxService,
  conversationService,
  flowService,
  messageService,
  queueMessageCreatedEvent,
} from "@chatbotx.io/business"
import {
  MessageTemplateUnavailableError,
  parseSendError,
} from "@chatbotx.io/business/errors"
import {
  SENT_FROM_INBOX_KEY,
  sentByUserAttributes,
} from "@chatbotx.io/database/partials"
import type { messageModel } from "@chatbotx.io/database/schema"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { emit } from "@chatbotx.io/event-bus"
import {
  BROADCAST_PAYLOAD_TYPE,
  type ButtonStepProps,
  buttonStepDefaultFn,
  buttonTypes,
  extractMessengerTemplateParams,
  findMessengerTokenVariable,
  isBulkOutboundMetadata,
  type MessengerTemplateButtonParam,
  type MessengerTemplateComponent,
  type MessengerTemplateParams,
  type MetadataPayload,
  messageEventTypeSchema,
  pairMessengerFlowButtonsWithTemplate,
  type SendMessengerTemplateMessageStepSchema,
  startExternalFlowStepDefaultFn,
  stepTypes,
} from "@chatbotx.io/flow-config"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { resolveStackFrames } from "@chatbotx.io/utils/error-log"
import { isManualSend, type SendFrom } from "@chatbotx.io/utils/send-from"
import { contactVariableService } from "@chatbotx.io/variables"
import type {
  BotResponseTrackingContext,
  ChatJobSendMessengerTemplateMessage,
} from "@chatbotx.io/worker-config"
import {
  replaceMessengerTemplateVariables,
  validateMessengerTemplate,
} from "../../integration/handlers/messenger-template-handler"
import { logger } from "../../lib/logger"
import { skipIfBroadcastNotSendable } from "../utils/broadcast-sendable-guard"
import { applyMiniAppResumeToTemplateParams } from "../utils/messenger-template-mini-app"
import {
  shouldSuppressRetryableChannelError,
  willSendRetry,
} from "../utils/retry"
import { checkReviewChatJob } from "../utils/review-chat-guard"
import { recordTemplateSent } from "./record-template-sent"
import {
  isDeliveredDirectMessage,
  markConversationReadAfterDelivery,
  sendFlowStepToChannel,
  settleFailedTemplateMessage,
} from "./send-message"
import {
  recordTemplateSentEvent,
  recordTemplateThrowEvent,
} from "./template-webhook-events"

export interface ProcessMessengerTemplateParams {
  broadcastId?: string
  contactInbox: ContactInboxModel
  conversation: ConversationModel
  flow?: {
    id: string
    versionId?: string
  }
  isBulkBroadcast?: boolean
  metadata?: MetadataPayload
  /** See `ProcessWhatsappTemplateParams["sendFrom"]`. */
  sendFrom?: SendFrom
  /** The inbox user who sent the running flow, for `{{admin_name}}` in the params. */
  sentByUserId?: string
  step?: SendMessengerTemplateMessageStepSchema
  template: SendMessengerTemplateMessageStepSchema["template"]
  trackingContext?: BotResponseTrackingContext
  /**
   * Whether a rethrow from here produces another `message:failed` for this same
   * send — a BullMQ attempt still in hand. Defaults to terminal: the flow-step
   * caller swallows the rethrow and never retries.
   */
  willRetryOnThrow?: boolean
}

export interface ProcessMessengerTemplateResult {
  message: typeof messageModel.$inferSelect
  messageId: string
  providerMessageId?: string
}

// Meta's own error for a template send that leaves a header variable out:
// (#100 - 1893029) "Missing one or more header params". The pre-send guard
// reuses its code/subcode so error logs group it with the provider error.
const MISSING_HEADER_PARAMS_ERROR = { code: 100, subCode: 1_893_029 } as const

function mergeMessengerTemplateButtonParams(
  params: MessengerTemplateParams,
  templateButtonParams: MessengerTemplateParams["button"],
): MessengerTemplateParams {
  if (!templateButtonParams || templateButtonParams.length === 0) {
    return params
  }

  const buttonKey = (button: MessengerTemplateButtonParam) =>
    `${button.sub_type}:${button.index ?? ""}`
  const templateButtonsByKey = new Map(
    templateButtonParams.map((button) => [buttonKey(button), button]),
  )
  // A URL suffix left blank in the step falls back to the template's default,
  // the recipient's token variable for a Mini App or Minigame link.
  let filledBlankSuffix = false
  // An entry saved without `index` gets its array position, the same fallback
  // the Messenger sender applies, so it matches its template button.
  const indexedButtons = (params.button ?? []).map((button, position) =>
    button.index === undefined ? { ...button, index: position } : button,
  )
  const currentButtons = indexedButtons.map((button) => {
    const defaultText = templateButtonsByKey.get(buttonKey(button))?.text
    if (button.sub_type !== "url" || button.text?.trim() || !defaultText) {
      return button
    }
    filledBlankSuffix = true
    return { ...button, text: defaultText }
  })
  const currentKeys = new Set(currentButtons.map(buttonKey))
  const missingButtons = templateButtonParams.filter(
    (button) => !currentKeys.has(buttonKey(button)),
  )

  if (missingButtons.length === 0 && !filledBlankSuffix) {
    return params
  }

  return {
    ...params,
    button: [...currentButtons, ...missingButtons].sort(
      (left, right) => (left.index ?? 0) - (right.index ?? 0),
    ),
  }
}

/**
 * The params kept on the message row and pushed to the inbox: a URL suffix
 * built from a Mini App or Minigame token keeps its unresolved variable, so
 * no one reading the conversation can reuse the contact's signed token.
 */
function maskTokenButtonParams(
  unresolvedParams: MessengerTemplateParams,
  resolvedParams: MessengerTemplateParams,
): MessengerTemplateParams {
  if (!resolvedParams.button) {
    return resolvedParams
  }
  return {
    ...resolvedParams,
    button: resolvedParams.button.map((button, position) => {
      const unresolvedText = unresolvedParams.button?.[position]?.text
      return button.sub_type === "url" &&
        findMessengerTokenVariable(unresolvedText)
        ? { ...button, text: unresolvedText }
        : button
    }),
  }
}

/**
 * Pre-send guard: every header variable (including one inside an IMAGE "text
 * and image" header) needs a value, or Meta rejects the send. Sends saved
 * before image-header variables were collected have no `header` entry and
 * there is no safe value to invent, so fail fast with a permanent error —
 * before any message row or API call — until the send is re-saved.
 */
function assertMessengerHeaderParamsProvided(props: {
  requiredHeader: MessengerTemplateParams["header"]
  providedHeader: MessengerTemplateParams["header"]
  templateName: string
}): void {
  const requiredCount = props.requiredHeader?.length ?? 0
  const providedCount =
    props.providedHeader?.filter((param) => param.type === "text").length ?? 0

  if (providedCount >= requiredCount) {
    return
  }

  throw new ChannelError(
    `Messenger template "${props.templateName}" is missing a value for a header variable`,
    ChannelErrorCategory.PAYLOAD_INVALID,
    MISSING_HEADER_PARAMS_ERROR,
  )
}

export async function processMessengerTemplate(
  params: ProcessMessengerTemplateParams,
): Promise<ProcessMessengerTemplateResult> {
  const {
    conversation,
    contactInbox,
    template,
    broadcastId,
    flow,
    step,
    trackingContext,
    metadata,
    isBulkBroadcast,
    willRetryOnThrow = false,
    sentByUserId,
    sendFrom,
  } = params
  const isBroadcastSend = metadata?.type === BROADCAST_PAYLOAD_TYPE
  const isBulkOutbound = isBulkOutboundMetadata(
    metadata,
    isBulkBroadcast || broadcastId !== undefined,
  )

  const eventLogData = {
    context: {
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      channel: contactInbox.channel,
      contactInboxId: contactInbox.id,
      inboxId: contactInbox.inboxId,
      sourceId: contactInbox.sourceId,
    },
    action: {
      flowId: flow?.id || "",
      flowVersionId: flow?.versionId || "",
    },
    stepId: step?.id || "",
    nodeId: step?.nodeId || "",
    metadata,
  }

  let newMessage: typeof messageModel.$inferSelect | null = null
  // Set once the provider accepted the template: a failure after that point is
  // bookkeeping, and the delivered message must not be removed or marked.
  let isDispatched = false
  // Set by `sendFlowStepToChannel` once the channel accepted it, even if its bookkeeping then throws.
  const dispatch = { accepted: false }

  try {
    const validated = await validateMessengerTemplate(
      template.id,
      contactInbox.inboxId,
    )
    if (!validated) {
      logger.error(
        { templateId: template.id, inboxId: contactInbox.inboxId },
        "Messenger template validation failed - not approved or not found",
      )
      throw new MessageTemplateUnavailableError(template.id)
    }

    // Extracted once per send and shared by the header guard and the button
    // merge below.
    const requiredParams = extractMessengerTemplateParams(
      (validated.template.components as MessengerTemplateComponent[]) || [],
      template.parameterFormat,
    )
    assertMessengerHeaderParamsProvided({
      requiredHeader: requiredParams.header,
      providedHeader: template.params.header,
      templateName: template.name,
    })

    const variables = await contactVariableService.getAll({
      contactId: conversation.contactId,
      contactInbox,
      conversation,
      sentByUserId,
    })
    const completeParams = mergeMessengerTemplateButtonParams(
      template.params,
      requiredParams.button,
    )
    const replacedParams = await replaceMessengerTemplateVariables({
      templateParams: completeParams,
      variables,
      parameterFormat: template.parameterFormat,
    })
    // Sent only: the stored message keeps the masked params below, so the
    // resume token never reaches the inbox.
    const sentParams = flow
      ? await applyMiniAppResumeToTemplateParams({
          workspaceId: conversation.workspaceId,
          contactId: conversation.contactId,
          conversationId: conversation.id,
          contactInboxId: contactInbox.id,
          flowId: flow.id,
          flowVersionId: flow.versionId,
          metadata,
          components:
            (validated.template.components as MessengerTemplateComponent[]) ||
            [],
          params: replacedParams,
          flowButtons: step?.buttons ?? [],
        })
      : replacedParams

    const contentAttributes = {
      type: "messenger_template",
      template: {
        name: template.name,
        language: template.language,
        id: template.id,
        params: maskTokenButtonParams(completeParams, replacedParams),
        parameterFormat: template.parameterFormat,
      },
      stepId: step?.id,
      nodeId: step?.nodeId,
      ...(broadcastId && { broadcastId }),
      ...(flow && { flowId: flow.id }),
      ...(flow && { flowVersionId: flow.versionId }),
      ...(trackingContext && { trackingContext }),
      metadata,
      ...(sendFrom && { [SENT_FROM_INBOX_KEY]: sendFrom === "inbox" }),
      ...(isManualSend(sendFrom) ? sentByUserAttributes(sentByUserId) : {}),
    }

    newMessage = await messageService.create({
      id: createId(),
      contactInboxId: contactInbox.id,
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: `Template: ${template.name}`,
      contentAttributes,
    })
    const createdMessage = newMessage

    const trackingInvalidation =
      await conversationService.recordOutboundMessageActivity({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        contactInboxId: contactInbox.id,
        contactId: contactInbox.contactId,
        at: createdMessage.createdAt,
        // Template sends are proactive, never a reply to the last message.
        closeHumanReplyWindow: false,
      })
    if (trackingInvalidation) {
      await contactInboxService.invalidateTracking(trackingInvalidation)
    }

    if (!isBulkOutbound) {
      queueMessageCreatedEvent(
        conversation.workspaceId,
        newMessage,
        conversation,
      )
    }

    const result = await sendFlowStepToChannel({
      conversation,
      contactInbox,
      flowId: flow?.id ?? "",
      flowVersionId: flow?.versionId,
      step: {
        id: step?.id ?? createId(),
        nodeId: step?.nodeId ?? createId(),
        stepType: stepTypes.enum.sendMessengerTemplateMessage,
        buttons: step?.buttons ?? [],
        template: { ...template, params: sentParams },
      },
      metadata,
      messageId: newMessage.id,
      botSentAnalytics: {
        triggerHandler: "processMessengerTemplate",
        triggerType: "message_bot_sent_messenger_template",
      },
      dispatch,
    })
    isDispatched = true
    await recordTemplateSentEvent(
      { conversation, contactInbox, message: newMessage },
      result.sentCount,
    )

    // Same rule as a flow reply: a delivered bot DM honours the inbox's
    // markReadOnOutbound option. Own-send echoes are ignored by the receive
    // path, so the send result is the only delivery signal.
    if (isDeliveredDirectMessage({ message: createdMessage, result })) {
      await markConversationReadAfterDelivery({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        inboxId: contactInbox.inboxId,
        readAt: createdMessage.createdAt,
        silent: isBulkOutbound,
      })
    }

    await recordTemplateSent({
      workspaceId: conversation.workspaceId,
      contactInbox,
      templateId: template.id,
      message: newMessage,
    })

    await emit(messageEventTypeSchema.enum["message:sent"], {
      ...eventLogData,
      action: { messageId: newMessage.id, flowId: flow?.id || "" },
      occurredAt: new Date(),
    })

    const providerMessageId = result?.messageIds?.[0]

    if (providerMessageId) {
      try {
        await messageService.updateSourceId({
          id: newMessage.id,
          sourceId: providerMessageId,
          workspaceId: conversation.workspaceId,
          createdAt: newMessage.createdAt,
        })
      } catch (err) {
        logger.error(
          err,
          "Failed to persist Messenger template sourceId after a successful send",
        )
      }
    }

    return {
      messageId: newMessage.id,
      providerMessageId,
      message: { ...newMessage, sourceId: providerMessageId || null },
    }
  } catch (error) {
    const errorData = await parseSendError(error)

    logger.error(
      {
        error,
        messageId: newMessage?.id,
        conversationId: conversation.id,
        templateId: template.id,
      },
      "Failed to send Messenger template to provider",
    )

    const willRetry = willSendRetry({
      error,
      channel: contactInbox.channel,
      willRetryOnThrow,
      isBroadcast: isBroadcastSend,
    })

    await emit(messageEventTypeSchema.enum["message:failed"], {
      ...eventLogData,
      action: {
        messageId: newMessage?.id || "",
        flowId: flow?.id || "",
      },
      errorData,
      // Captured here while the throw is still in hand: `errorData` is a
      // stackless `ParsedError`, so `ErrorLog.stackTrace` has no other source.
      errorStack: resolveStackFrames(error),
      occurredAt: new Date(),
      willRetry,
    })

    if (newMessage && !isDispatched) {
      // Before the settle can delete the row.
      await recordTemplateThrowEvent(
        { conversation, contactInbox, message: newMessage },
        { accepted: dispatch.accepted, willRetry, error: errorData },
      )
      await settleFailedTemplateMessage({
        message: newMessage,
        conversationId: conversation.id,
        workspaceId: conversation.workspaceId,
        errorMessage: errorData.message,
        sendFrom,
        silent: isBulkOutbound,
        willRetry,
      })
    }

    throw error
  }
}

export async function sendMessengerTemplateMessage(
  data: ChatJobSendMessengerTemplateMessage["data"],
  willRetryOnThrow = false,
): Promise<ProcessMessengerTemplateResult | undefined> {
  const {
    conversation,
    templateId,
    broadcastId,
    templateData,
    buttons: jobButtons,
    contactInbox,
    metadata,
  } = data
  const isBroadcastSend = metadata?.type === BROADCAST_PAYLOAD_TYPE

  if (
    checkReviewChatJob({
      action: "sendMessengerTemplateMessage",
      conversation,
    })
  ) {
    return
  }

  if (
    await skipIfBroadcastNotSendable({
      broadcastId,
      contactId: conversation.contactId,
      handler: "sendMessengerTemplateMessage",
    })
  ) {
    return
  }

  const eventLogData = {
    context: {
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      channel: contactInbox.channel,
      contactInboxId: contactInbox.id,
      inboxId: contactInbox.inboxId,
      sourceId: contactInbox.sourceId,
    },
    action: {
      flowId: "",
    },
    stepId: "",
    nodeId: "",
    metadata,
  }

  try {
    const validated = await validateMessengerTemplate(
      templateId,
      contactInbox.inboxId,
    )

    if (!validated) {
      const error = new MessageTemplateUnavailableError(templateId)
      await emit(messageEventTypeSchema.enum["message:failed"], {
        ...eventLogData,
        action: { messageId: "", flowId: "" },
        errorData: await parseSendError(error),
        errorStack: resolveStackFrames(error),
        occurredAt: new Date(),
        willRetry: willSendRetry({
          error,
          channel: contactInbox.channel,
          willRetryOnThrow,
          isBroadcast: isBroadcastSend,
        }),
      })
      throw error
    }

    const { template } = validated
    const parameterFormat =
      (template.parameterFormat as "POSITIONAL" | "NAMED") || "POSITIONAL"

    // buttons is now a separate typed field in the job data (T5 fix)
    const storedButtons = jobButtons

    const templateParams: MessengerTemplateParams =
      templateData ??
      extractMessengerTemplateParams(
        (template.components as MessengerTemplateComponent[]) || [],
        parameterFormat,
      )

    // Find any active flow in the workspace to use as encoding context for
    // template buttons that have no configured flowId. On tap, runFlowPostback
    // will locate this flow but the fresh buttonId (cuid2) won't exist in its
    // nodes, so getNodeFromButton returns undefined → graceful no-op return.
    // This mirrors how send-text step buttons with no action work.
    const contextFlow = storedButtons?.some((b) => !b.flowId)
      ? await flowService.findAnyActive({
          workspaceId: conversation.workspaceId,
        })
      : null

    // Reconstruct ButtonStepProps for ALL stored broadcast buttons.
    // Buttons with a flowId → startExternalFlow; buttons without → null type
    // (no-op on tap via the contextFlow encoding above).
    const boundButtons: ButtonStepProps[] = (storedButtons ?? []).map(
      (b): ButtonStepProps =>
        b.flowId
          ? {
              id: createId(),
              label: b.label,
              buttonType: buttonTypes.enum.startExternalFlow,
              beforeStep: startExternalFlowStepDefaultFn({ flowId: b.flowId }),
              steps: [],
            }
          : buttonStepDefaultFn({ label: b.label }),
    )
    // Each binding goes on its template position and every other position
    // gets a button of its own (an API send has none), so each carries a
    // payload and its tap can be counted. The lookup above stays keyed on the
    // stored bindings, so a send with none looks up no flow.
    const stepButtons = pairMessengerFlowButtonsWithTemplate(
      (template.components as MessengerTemplateComponent[]) || [],
      boundButtons,
    )

    const result = await processMessengerTemplate({
      conversation,
      contactInbox,
      willRetryOnThrow,
      template: {
        id: template.id,
        name: template.name,
        language: template.language,
        parameterFormat,
        params: templateParams,
      },
      broadcastId,
      metadata,
      isBulkBroadcast: broadcastId !== undefined,
      // Pass contextFlow so unconfigured buttons are encoded with a valid flowId.
      ...(contextFlow && { flow: { id: contextFlow.id } }),
      ...(stepButtons.length > 0 && {
        step: {
          id: createId(),
          nodeId: createId(),
          stepType: stepTypes.enum.sendMessengerTemplateMessage,
          template: {
            id: template.id,
            name: template.name,
            language: template.language,
            parameterFormat,
            params: templateParams,
          },
          buttons: stepButtons,
        },
      }),
    })

    return result
  } catch (error) {
    logger.error(
      {
        error,
        conversationId: conversation.id,
        templateId,
        broadcastId,
      },
      "Error sending Messenger template message for broadcast",
    )
    if (
      shouldSuppressRetryableChannelError(error, contactInbox.channel, {
        isBroadcast: isBroadcastSend,
      })
    ) {
      return
    }
    throw error
  }
}
