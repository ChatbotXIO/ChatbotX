import {
  contactInboxService,
  conversationService,
  messageService,
  messageStatusBranchService,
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
  addQuickReplySourcePayloads,
  BROADCAST_PAYLOAD_TYPE,
  bindWaTemplateQuickReplyButtons,
  extractTemplateParams,
  isBulkOutboundMetadata,
  type MetadataPayload,
  messageEventTypeSchema,
  type SendWaTemplateMessageStepSchema,
  stepTypes,
  type TemplateComponent,
  type WaTemplateStatusBranch,
} from "@chatbotx.io/flow-config"
import {
  ChannelError,
  ChannelErrorCategory,
  type MessageTemplateEntity,
  shouldAddressBySourceUserId,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { resolveStackFrames } from "@chatbotx.io/utils/error-log"
import { isManualSend, type SendFrom } from "@chatbotx.io/utils/send-from"
import { contactVariableService } from "@chatbotx.io/variables"
import type {
  BotResponseTrackingContext,
  ChatJobSendWhatsappTemplateMessage,
  ChatJobSendWhatsappTemplateToConversation,
} from "@chatbotx.io/worker-config"
import { assertPaymentRequestsSendable } from "../../integration/handlers/wa-payment-request-guard"
import {
  replaceWhatsappTemplateVariables,
  validateWhatsappTemplate,
} from "../../integration/handlers/wa-template-handler"
import { logger } from "../../lib/logger"
import { skipIfBroadcastNotSendable } from "../utils/broadcast-sendable-guard"
import {
  shouldSuppressRetryableChannelError,
  willSendRetry,
} from "../utils/retry"
import { checkReviewChatJob } from "../utils/review-chat-guard"
import { recordTemplateSent } from "./record-template-sent"
import { convertButtonsToTemplate } from "./send-flow-step"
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

// Meta rejects (error 131062) an authentication-category template sent to a
// Business-Scoped User ID (BSUID) recipient. Declared as data so the guard
// below stays a lookup, not a branch, and any future restricted category
// Meta adds is a one-line change.
const bsuidRestrictedTemplateCategories = new Set(["AUTHENTICATION"])

/**
 * Pre-send guard (D5 in the BSUID plan): a BSUID-keyed contact-inbox cannot
 * receive an authentication-category template. Meta would return error
 * 131062, but failing fast here — before any API call — avoids a wasted
 * round trip and gives the caller a typed, categorized error instead of a
 * raw provider error. The error-mapper's 131062 entry is the safety net for
 * any send path that bypasses this call site.
 */
const assertTemplateAllowedForContactInbox = (props: {
  contactInbox: ContactInboxModel
  templateCategory: string
}): void => {
  const { contactInbox, templateCategory } = props
  if (
    shouldAddressBySourceUserId(contactInbox) &&
    bsuidRestrictedTemplateCategories.has(templateCategory)
  ) {
    throw new ChannelError(
      `Cannot send a ${templateCategory} template to a Business-Scoped User ID recipient`,
      ChannelErrorCategory.PAYLOAD_INVALID,
      { code: 131_062 },
    )
  }
}

export interface ProcessWhatsappTemplateParams {
  broadcastId?: string
  contactInbox: ContactInboxModel
  conversation: ConversationModel
  flow?: {
    id: string
    versionId?: string
    buttons: SendWaTemplateMessageStepSchema["buttons"]
  }
  /**
   * Set when a workspace member triggered this send: the sent analytics are
   * then recorded as a human agent message instead of a bot message.
   */
  humanSender?: { adminId: string }
  isBulkBroadcast?: boolean
  metadata?: MetadataPayload
  /**
   * Where the send was started (see `SendFrom`). `inbox` stamps the row so a
   * failed send keeps it with its error; anything else removes it.
   */
  sendFrom?: SendFrom
  /** The inbox user who sent the running flow, for `{{admin_name}}` in the params. */
  sentByUserId?: string
  /**
   * Statuses whose step button leads somewhere; they are recorded against the
   * provider message id so ingress keeps those statuses on the integration queue.
   */
  statusBranches?: readonly WaTemplateStatusBranch[]
  step?: SendWaTemplateMessageStepSchema
  template: SendWaTemplateMessageStepSchema["template"]
  trackingContext?: BotResponseTrackingContext
  /**
   * Whether a rethrow from here produces another `message:failed` for this same
   * send — a BullMQ attempt still in hand. Defaults to terminal: the flow-step
   * caller swallows the rethrow and never retries.
   */
  willRetryOnThrow?: boolean
}

export interface ProcessWhatsappTemplateResult {
  message: typeof messageModel.$inferSelect
  messageId: string
  providerMessageId?: string
}

type WaTemplateParams = SendWaTemplateMessageStepSchema["template"]["params"]

/**
 * Template quick-reply buttons route exactly like regular flow buttons: each
 * seeded step button already receives an encoded postback from
 * `convertButtonsToTemplate`. That same string becomes the quick_reply
 * component payload, so the value Meta echoes back in
 * `messages.button.payload` is the postback the flow-action handler routes.
 * Steps without a quick-reply tail (legacy flows, broadcasts) yield no
 * bindings and the params pass through untouched: `addQuickReplySourcePayloads`
 * then names the send, or Meta's default (button text) applies.
 */
function withQuickReplyButtonParams(props: {
  params: WaTemplateParams
  components: TemplateComponent[]
  stepButtons: SendWaTemplateMessageStepSchema["buttons"]
  flowButtonTemplates: ReturnType<typeof convertButtonsToTemplate>
}): WaTemplateParams {
  const postbackByButtonId = new Map(
    props.flowButtonTemplates.map((button) => [button.id, button.postback]),
  )

  const quickReplyParams = bindWaTemplateQuickReplyButtons(
    props.components,
    props.stepButtons,
  ).flatMap(({ templateButtonIndex, stepButton }) => {
    const payload = postbackByButtonId.get(stepButton.id)
    return payload
      ? [
          {
            sub_type: "quick_reply" as const,
            index: templateButtonIndex,
            payload,
          },
        ]
      : []
  })

  if (quickReplyParams.length === 0) {
    return props.params
  }

  // Generated postbacks must win over quick-reply payloads persisted by the
  // old form at the same template index — otherwise the send-layer dedupe
  // keeps the legacy payload and the connected flow branch never routes.
  const boundIndexes = new Set(quickReplyParams.map((param) => param.index))
  const withoutBoundLegacyQuickReplies = (props.params.button ?? []).filter(
    (param) =>
      !(
        param?.sub_type === "quick_reply" &&
        typeof param.index === "number" &&
        boundIndexes.has(param.index)
      ),
  )

  return {
    ...props.params,
    button: [...withoutBoundLegacyQuickReplies, ...quickReplyParams],
  }
}

export async function processWhatsappTemplate(
  params: ProcessWhatsappTemplateParams,
): Promise<ProcessWhatsappTemplateResult> {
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
    humanSender,
    sentByUserId,
    statusBranches,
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
    const validated = await validateWhatsappTemplate(
      template.id,
      contactInbox.inboxId,
    )
    if (!validated) {
      logger.error(
        { templateId: template.id, inboxId: contactInbox.inboxId },
        "Template validation failed - not approved or not found",
      )
      throw new MessageTemplateUnavailableError(template.id)
    }

    assertTemplateAllowedForContactInbox({
      contactInbox,
      templateCategory: validated.template.category,
    })

    const variables = await contactVariableService.getAll({
      contactId: conversation.contactId,
      contactInbox,
      conversation,
      sentByUserId,
    })
    const templateComponents =
      (validated.template.components as TemplateComponent[]) || []
    const replacedParams = await replaceWhatsappTemplateVariables({
      templateParams: template.params,
      variables,
      // Authoritative source for NAMED vs POSITIONAL placeholders, so the send
      // works even for broadcasts/flows saved before named-parameter support.
      components: templateComponents,
    })

    assertPaymentRequestsSendable({
      params: replacedParams,
      components: templateComponents,
    })

    const flowButtons = flow?.buttons ?? []
    const flowButtonTemplates =
      flow && flowButtons.length > 0
        ? convertButtonsToTemplate({
            channel: contactInbox.channel,
            flowId: flow.id,
            flowVersionId: flow.versionId,
            buttons: flowButtons,
            metadata,
            contactInboxId: contactInbox.id,
          })
        : []

    const resolvedParams = addQuickReplySourcePayloads({
      params: withQuickReplyButtonParams({
        params: replacedParams,
        components: templateComponents,
        stepButtons: flowButtons,
        flowButtonTemplates,
      }),
      components: templateComponents,
      metadata,
    })

    const contentAttributes = {
      type: "whatsapp_template",
      template: {
        name: template.name,
        language: template.language,
        id: template.id,
        params: resolvedParams,
      },
      stepId: step?.id,
      nodeId: step?.nodeId,
      ...(broadcastId && { broadcastId }),
      ...(flow && { flowId: flow.id }),
      ...(flow && { flowVersionId: flow.versionId }),
      ...(trackingContext && { trackingContext }),
      payload: {} as MessageTemplateEntity["payload"],
      metadata,
      ...(sendFrom && { [SENT_FROM_INBOX_KEY]: sendFrom === "inbox" }),
      ...sentByUserAttributes(
        humanSender?.adminId ??
          (isManualSend(sendFrom) ? sentByUserId : undefined),
      ),
    }

    if (flowButtonTemplates.length > 0) {
      contentAttributes.payload = {
        templateType: "button",
        buttons: flowButtonTemplates,
      }
    }

    newMessage = await messageService.create({
      contactInboxId: contactInbox.id,
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      messageType: "outgoing",
      contentType: "text",
      senderType: "bot",
      sourceId: null,
      text: `Template: ${template.name}`,
      contentAttributes,
      createdAt: new Date(),
    })

    if (!newMessage) {
      throw new Error("Failed to insert message record")
    }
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
      flowId: flow?.id || "",
      flowVersionId: flow?.versionId || "",
      step: {
        id: step?.id ?? createId(),
        nodeId: step?.nodeId ?? createId(),
        stepType: stepTypes.enum.sendWaTemplateMessage,
        buttons: [],
        // Send the variable-resolved params (plus injected quick-reply
        // payloads) to the channel. The raw `template.params` still holds
        // unresolved tokens like {{first_name}}; the integration builds the
        // Graph API payload verbatim and cannot resolve them, so the recipient
        // would otherwise receive literal tokens.
        template: { ...template, params: resolvedParams },
      },
      metadata,
      messageId: newMessage.id,
      // Any responder may send a template and it never changes thread
      // ownership, so the conversation-routing send gate lets it through.
      isTemplateMessage: true,
      botSentAnalytics: {
        triggerHandler: "processWhatsappTemplate",
        triggerType: humanSender
          ? "message_human_sent_whatsapp_template"
          : "message_bot_sent_whatsapp_template",
      },
      humanSender: humanSender && {
        ...humanSender,
        occurredAt: createdMessage.createdAt,
      },
      dispatch,
    })
    isDispatched = true
    // Announced here, not inside sendFlowStepToChannel: this handler passes it no
    // `messageCreatedAt` because its own sourceId save below is not interchangeable
    // with `updateMessageSourceId` (its result gates the status-branch marker).
    await recordTemplateSentEvent(
      { conversation, contactInbox, message: newMessage },
      result.sentCount,
    )

    // Same rule as a flow reply: a delivered bot DM honours the inbox's
    // markReadOnOutbound option. Templates get no channel echo on WhatsApp, so
    // the send result is the only delivery signal.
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
      action: { messageId: "", flowId: flow?.id || "" },
      occurredAt: new Date(),
    })

    const providerMessageId = result?.messageIds?.[0]

    let isSourceIdSaved = false
    if (providerMessageId) {
      try {
        const updated = await messageService.updateSourceId({
          id: newMessage.id,
          sourceId: providerMessageId,
          workspaceId: conversation.workspaceId,
          createdAt: newMessage.createdAt,
        })
        isSourceIdSaved = updated !== null
      } catch (err) {
        logger.error(
          err,
          "Failed to persist WhatsApp template sourceId after a successful send",
        )
      }
    }

    if (providerMessageId && isSourceIdSaved && statusBranches?.length) {
      // Ingress reads this marker to keep those statuses on `integration`.
      // Written only once the sourceId is saved: a status handled with the
      // marker must find its message, while one arriving before it goes to
      // `low` and runs later.
      await messageStatusBranchService.mark({
        channel: contactInbox.channel,
        providerMessageId,
        statuses: statusBranches,
      })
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
      "Failed to send WhatsApp template to provider",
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

export async function sendWhatsappTemplateMessage(
  data: ChatJobSendWhatsappTemplateMessage["data"],
  willRetryOnThrow = false,
): Promise<ProcessWhatsappTemplateResult | undefined> {
  const {
    conversation,
    templateId,
    broadcastId,
    templateData,
    contactInbox,
    metadata,
  } = data
  const isBroadcastSend = metadata?.type === BROADCAST_PAYLOAD_TYPE

  if (
    checkReviewChatJob({
      action: "sendWhatsappTemplateMessage",
      conversation,
    })
  ) {
    return
  }

  if (
    await skipIfBroadcastNotSendable({
      broadcastId,
      contactId: conversation.contactId,
      handler: "sendWhatsappTemplateMessage",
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
    const validated = await validateWhatsappTemplate(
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
    const templateParams =
      templateData ??
      extractTemplateParams((template.components as TemplateComponent[]) || [])

    const result = await processWhatsappTemplate({
      conversation,
      contactInbox,
      willRetryOnThrow,
      template: {
        id: template.id,
        name: template.name,
        language: template.language,
        params: templateParams,
      },
      broadcastId,
      isBulkBroadcast: broadcastId !== undefined,
      metadata,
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
      "Error sending WhatsApp template message for broadcast",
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

/**
 * Sends one approved WhatsApp template to a single open conversation with the
 * agent's runtime params. Shares the whole delivery engine with the broadcast
 * path (`processWhatsappTemplate`: variable resolution, message row, realtime,
 * provider send, `isTemplateMessage` 24h/standby bypass) but skips the
 * broadcast sendability guard, since there is no broadcast.
 */
export async function sendWhatsappTemplateToConversation(
  data: ChatJobSendWhatsappTemplateToConversation["data"],
  willRetryOnThrow = false,
): Promise<ProcessWhatsappTemplateResult | undefined> {
  const {
    conversation,
    contactInbox,
    templateId,
    templateData,
    metadata,
    initiatedBy,
    adminId,
    sendFrom,
  } = data

  if (
    checkReviewChatJob({
      action: "sendWhatsappTemplateToConversation",
      conversation,
    })
  ) {
    return
  }

  try {
    const validated = await validateWhatsappTemplate(
      templateId,
      contactInbox.inboxId,
    )
    if (!validated) {
      throw new Error(
        `WhatsApp template not found or not approved: ${templateId}`,
      )
    }

    const { template } = validated
    const templateParams =
      templateData ??
      extractTemplateParams((template.components as TemplateComponent[]) || [])

    return await processWhatsappTemplate({
      conversation,
      contactInbox,
      willRetryOnThrow,
      template: {
        id: template.id,
        name: template.name,
        language: template.language,
        params: templateParams,
      },
      metadata,
      humanSender: initiatedBy === "user" && adminId ? { adminId } : undefined,
      sendFrom,
    })
  } catch (error) {
    logger.error(
      { err: error, conversationId: conversation.id, templateId },
      "Error sending WhatsApp template message to conversation",
    )
    if (shouldSuppressRetryableChannelError(error, contactInbox.channel)) {
      return
    }
    throw error
  }
}
