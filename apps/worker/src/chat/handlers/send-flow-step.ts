import {
  botMessageFallbackReasons,
  botMessageResults,
  botMessageRouteTypes,
  trackingResponseTypes,
} from "@chatbotx.io/analytics"
import {
  appointmentCalendarService,
  channelPostShareService,
  contactInboxService,
  conversationService,
  messageService,
  type PreparedChannelPostShare,
  type PreparedProductMessage,
  productMessageService,
  publishGuestRealtimeEvent,
  queueMessageCreatedEvent,
  resolveCollectionStep,
  resolveMediaUrl,
  resolveTenantSettings,
} from "@chatbotx.io/business"
import { logProviderErrorForChannel } from "@chatbotx.io/business/error-log"
import { parseSendError } from "@chatbotx.io/business/errors"
import { wrapOpenLinkUrl } from "@chatbotx.io/business/open-link"
import { getPublicFileUrl } from "@chatbotx.io/business/utils"
import {
  channelTypes,
  DELIVERY_CHANNEL_KEY,
  messageTypes,
  SENT_FROM_INBOX_KEY,
  senderTypes,
  sentByUserAttributes,
} from "@chatbotx.io/database/partials"
import type { MessageWithAttachments } from "@chatbotx.io/database/repositories"
import type { messageModel } from "@chatbotx.io/database/schema"
import type {
  AttachmentModel,
  ContactInboxModel,
  ConversationModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import { signAppointmentWebviewToken } from "@chatbotx.io/encryption"
import { emit } from "@chatbotx.io/event-bus"
import { uploadFileFromUrl } from "@chatbotx.io/filesystem"
import {
  appendCodeToMagicLink,
  type ButtonStepProps,
  buttonTypes,
  channelDeliverableStepTypes,
  encodeButtonPayload,
  extractMetadata,
  getChannelFlowPolicy,
  isBulkOutboundMetadata,
  isNativeButtonType,
  isProactiveOutboundMetadata,
  type MetadataPayload,
  messageEventTypeSchema,
  postCommentRefFromMetadata,
  type SendCardStepSchema,
  type SendChannelPostStepSchema,
  sendsAsNativeCopyButton,
  stepSupport,
  stepTypes,
} from "@chatbotx.io/flow-config"
import { logDiagnostic } from "@chatbotx.io/logger"
import { RealtimeEventType } from "@chatbotx.io/realtime-protocol"
import {
  IntegrationException,
  isSmsNotOptedInError,
  isVoiceCallEndedError,
  type MessageButtonTemplate,
  type MessageCardTemplate,
  type SendFlowStepData,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { resolveStackFrames } from "@chatbotx.io/utils/error-log"
import { isManualSend } from "@chatbotx.io/utils/send-from"
import { resolveContactVariablesDeep } from "@chatbotx.io/variables"
import type {
  ChatJobSendChatMessage,
  ChatJobSendFlowStep,
} from "@chatbotx.io/worker-config"
import { normalizeError } from "universal-error-normalizer"
import { isBulkSendOrigin } from "../../lib/bulk-send-origin"
import {
  settleCommentAutomationDelivered,
  settleCommentAutomationFailure,
} from "../../lib/comment-automation-anchor"
import { logger } from "../../lib/logger"
import { resolveCallPhoneButtons } from "../utils/call-phone-buttons"
import {
  clampButtonLabelsToChannel,
  clampQuickReplyLabelsToChannel,
} from "../utils/clamp-button-labels"
import { clampCardButtonsToChannel } from "../utils/clamp-card-buttons"
import { warnUncopyableCopyTextButtons } from "../utils/copy-text-buttons"
import { resolveMiniAppLinks } from "../utils/mini-app-buttons"
import { checkReviewChatJob } from "../utils/review-chat-guard"
import {
  rememberSmsDirectMessage,
  toSmsDirectContactInbox,
} from "../utils/sms-direct"
import { mapStepButtons } from "../utils/step-buttons"
import { resolveStoredStepContent } from "../utils/stored-step-content"
import { stripUnsupportedMediaFields } from "../utils/strip-unsupported-media-fields"
import {
  isDeliveredDirectMessage,
  markConversationReadAfterDelivery,
  recordOutgoingWebhookEvent,
  sendFlowStepToChannel,
  sendMessageToChannel,
  settleFailedOutgoingMessage,
  settleSmsNotOptedIn,
} from "./send-message"
import { processMessengerTemplate } from "./send-messenger-template"
import { processWhatsappTemplate } from "./send-whatsapp-template"

type MessageWithResolvedAttachmentUrls = MessageModel & {
  attachments: (AttachmentModel & { url: string | null })[]
}

const resolveMessageAttachmentUrls = async (
  message: MessageModel | MessageWithAttachments,
  context: { channel: string; storageUrl: string; workspaceId: string },
): Promise<MessageModel | MessageWithResolvedAttachmentUrls> => {
  if (!("attachments" in message && Array.isArray(message.attachments))) {
    return message
  }

  return {
    ...message,
    attachments: await Promise.all(
      message.attachments.map(async (attachment) => {
        // Outbound attachments are freshly uploaded/copied storage keys. Proxy
        // and failed-origin handling remains defensive for legacy row shapes.
        const url = await resolveMediaUrl(
          {
            kind: "attachment",
            workspaceId: context.workspaceId,
            attachmentId: attachment.id,
            originPath: attachment.originPath,
            channel: context.channel,
            messageCreatedAt: message.createdAt,
          },
          (key) => getPublicFileUrl(key, context.storageUrl),
        )
        return { ...attachment, url }
      }),
    ),
  }
}

const isBlankTextCarrierStep = (step: SendFlowStepData) => {
  if (
    step.stepType === stepTypes.enum.sendText ||
    step.stepType === stepTypes.enum.whatsappCallButton ||
    step.stepType === stepTypes.enum.sendViewCatalog
  ) {
    return !step.text.trim()
  }

  if (step.stepType === stepTypes.enum.sendQuickReply) {
    return !step.message.trim()
  }

  return false
}

const BOOKING_PUBLIC_LINK_PATH_REGEX = /^\/booking\/([^/]+)$/

const extractBookingPublicLinkSlug = (url: string): string | null => {
  try {
    const parsedUrl = new URL(url)
    const match = parsedUrl.pathname.match(BOOKING_PUBLIC_LINK_PATH_REGEX)
    return match?.[1] ? decodeURIComponent(match[1]) : null
  } catch {
    return null
  }
}

const findTargetContactInbox = ({
  workspaceId,
  contactId,
  contactInboxId,
}: {
  workspaceId: string
  contactId: string
  contactInboxId?: string
}) => {
  if (contactInboxId) {
    return contactInboxService.findByUncached({
      where: { id: contactInboxId, contactId },
    })
  }

  return contactInboxService.findRecentByContactId({ workspaceId, contactId })
}

export const convertButtonsToTemplate = (props: {
  channel: string
  flowId: string
  flowVersionId?: string
  buttons: ButtonStepProps[]
  metadata?: MetadataPayload
  contactInboxId?: string
}): MessageButtonTemplate[] => {
  const { channel, flowId, flowVersionId, buttons, metadata, contactInboxId } =
    props
  // A channel that cannot dial sends a call button as a reply button (see
  // `resolveCallPhoneButtons`), so it is stored as one too.
  const dialsCallButtons = isNativeButtonType(
    channel,
    buttonTypes.enum.callPhoneNumber,
  )
  const broadcastId = extractMetadata("broadcastId", metadata)
  const sequenceStepId = extractMetadata("sequenceStepId", metadata)
  // Read the same way as the two above, and — critically — the same way each
  // integration's own encoder reads it. The channel re-encodes the payload the
  // contact actually taps, so any attribution that lives only here is invisible
  // to the click. See `send-button.ts` in messenger/instagram{,-facebook}.
  const commentAutomationId = extractMetadata("commentAutomationId", metadata)

  return buttons.map((button) => {
    const buttonPayload = encodeButtonPayload({
      flowId,
      flowVersionId,
      buttonId: button.id,
      broadcastId,
      sequenceStepId,
      contactInboxId,
      commentAutomationId,
    })

    if (button.buttonType === buttonTypes.enum.openWebsite) {
      return {
        id: button.id,
        label: button.label,
        buttonType: "url",
        url: appendCodeToMagicLink(button.beforeStep.url, buttonPayload),
        postback: buttonPayload,
      }
    }

    if (
      button.buttonType === buttonTypes.enum.callPhoneNumber &&
      dialsCallButtons
    ) {
      return {
        id: button.id,
        label: button.label,
        buttonType: "phoneNumber",
        phoneNumber: button.beforeStep.phoneNumber,
        postback: buttonPayload,
      }
    }

    // A Copy Text button the channel does not copy natively is sent — and so
    // stored — as a reply button (see `sendsAsNativeCopyButton`).
    if (sendsAsNativeCopyButton(channel, button)) {
      return {
        id: button.id,
        label: button.label,
        buttonType: "copyText",
        copyText: button.beforeStep.text,
        postback: buttonPayload,
      }
    }

    return {
      id: button.id,
      buttonType: "postback",
      label: button.label,
      postback: buttonPayload,
    }
  })
}

const signBookingButtonIfNeeded = async (props: {
  workspaceId: string
  contactId: string
  conversationId: string
  contactInboxId: string
  channel: string
  flowId: string
  flowVersionId?: string
  executedFlowVersionId?: string
  stepId: string
  appUrl: string
  button: ButtonStepProps
}): Promise<ButtonStepProps> => {
  const { button } = props
  if (!(button.buttonType === buttonTypes.enum.openWebsite)) {
    return button
  }
  const tokenFlowVersionId = props.flowVersionId ?? props.executedFlowVersionId
  if (!tokenFlowVersionId) {
    return button
  }

  const publicLinkSlug = extractBookingPublicLinkSlug(button.beforeStep.url)
  if (!publicLinkSlug) {
    return button
  }

  const calendar = await appointmentCalendarService.findByPublicLinkSlug({
    workspaceId: props.workspaceId,
    publicLinkSlug,
  })
  if (!calendar) {
    return button
  }

  const token = await signAppointmentWebviewToken({
    source: "flow",
    mode: "book",
    workspaceId: props.workspaceId,
    calendarId: calendar.id,
    contactId: props.contactId,
    conversationId: props.conversationId,
    contactInboxId: props.contactInboxId,
    channel: props.channel,
    flowId: props.flowId,
    flowVersionId: tokenFlowVersionId,
    stepId: props.stepId,
  })
  const pickerUrl = new URL("/booking/picker", props.appUrl)
  pickerUrl.searchParams.set("token", token)

  return {
    ...button,
    beforeStep: {
      ...button.beforeStep,
      url: pickerUrl.toString(),
    },
  }
}

const signBookingButtonsIfNeeded = async (props: {
  workspaceId: string
  contactId: string
  conversationId: string
  contactInboxId: string
  channel: string
  flowId: string
  flowVersionId?: string
  executedFlowVersionId?: string
  stepId: string
  appUrl: string
  buttons?: ButtonStepProps[]
}) => {
  if (!props.buttons?.length) {
    return props.buttons
  }
  return await Promise.all(
    props.buttons.map((button) =>
      signBookingButtonIfNeeded({ ...props, button }),
    ),
  )
}

const signBookingLinksInStep = async (props: {
  workspaceId: string
  contactId: string
  conversationId: string
  contactInboxId: string
  channel: string
  flowId: string
  flowVersionId?: string
  executedFlowVersionId?: string
  appUrl: string
  step: SendFlowStepData
}): Promise<SendFlowStepData> =>
  await mapStepButtons(
    props.step,
    async (buttons) =>
      (await signBookingButtonsIfNeeded({
        ...props,
        stepId: props.step.id,
        buttons,
      })) ?? [],
  )

/**
 * Route an `openWebsite` button's destination through the `/go` interstitial.
 *
 * Messenger's `web_url` button always opens Meta's in-app webview, which cannot
 * follow the custom-scheme handoff a link like `https://zalo.me/g/<id>` relies
 * on — the contact just gets a blank page. The interstitial carries App Links
 * meta tags so the button launches the native app instead, and falls back to a
 * single tappable button when it doesn't. `wrapOpenLinkUrl` decides what is
 * exempt (our own origin, unresolved variables, an app's own channel).
 *
 * Applied at step level, mirroring `signBookingLinksInStep` directly above, and
 * for the same reason: every channel encoder and `convertButtonsToTemplate`
 * both read the step this returns, so the wire payload and the persisted
 * `Message` row cannot drift apart.
 */
const wrapOpenLinkButtonIfNeeded = (props: {
  workspaceId: string
  appUrl: string
  channel: string
  button: ButtonStepProps
}): ButtonStepProps => {
  const { button } = props
  if (button.buttonType !== buttonTypes.enum.openWebsite) {
    return button
  }

  const url = wrapOpenLinkUrl({
    appUrl: props.appUrl,
    workspaceId: props.workspaceId,
    url: button.beforeStep.url,
    channel: props.channel,
  })

  if (url === button.beforeStep.url) {
    return button
  }

  return { ...button, beforeStep: { ...button.beforeStep, url } }
}

const wrapOpenLinkButtonsIfNeeded = (props: {
  workspaceId: string
  appUrl: string
  channel: string
  buttons?: ButtonStepProps[]
}) => {
  if (!props.buttons?.length) {
    return props.buttons
  }
  return props.buttons.map((button) =>
    wrapOpenLinkButtonIfNeeded({ ...props, button }),
  )
}

const wrapOpenLinksInStep = async (props: {
  workspaceId: string
  appUrl: string
  channel: string
  step: SendFlowStepData
}): Promise<SendFlowStepData> =>
  await mapStepButtons(
    props.step,
    (buttons) => wrapOpenLinkButtonsIfNeeded({ ...props, buttons }) ?? [],
  )

const convertCardsToTemplate = (props: {
  channel: string
  flowId: string
  flowVersionId?: string
  cards: SendCardStepSchema[]
  metadata?: MetadataPayload
  contactInboxId?: string
}): MessageCardTemplate[] => {
  const { cards, ...buttonProps } = props

  return cards.map((card) => ({
    id: card.id,
    title: card.title,
    subtitle: "subtitle" in card ? card.subtitle : undefined,
    imageUrl: "image" in card ? card.image?.url : undefined,
    buttons:
      "buttons" in card
        ? convertButtonsToTemplate({ ...buttonProps, buttons: card.buttons })
        : undefined,
  }))
}

/**
 * A `sendProducts` step stores product ids; the products to show are resolved
 * here, before any Message row exists, so a step that cannot be sent leaves no
 * phantom message behind. Throws `ProductMessageUnresolvableError` or a `validation`
 * exception, which the
 * caller's terminal catch records once.
 */
async function resolveProductMessageForStep(props: {
  step: SendFlowStepData
  conversation: Pick<ConversationModel, "workspaceId" | "contactId" | "id">
  contactInbox: Pick<ContactInboxModel, "channel" | "sourceId">
  flowId: string
  metadata?: MetadataPayload
}): Promise<PreparedProductMessage | undefined> {
  const { step, conversation, contactInbox, flowId, metadata } = props
  if (step.stepType !== stepTypes.enum.sendProducts) {
    return
  }

  const prepared = await productMessageService.prepareOutgoing({
    workspaceId: conversation.workspaceId,
    channel: contactInbox.channel,
    content: step,
    onMissing: "drop",
  })
  if (prepared.missing.length > 0) {
    const productIds = prepared.missing.map(({ productId }) => productId)
    logger.warn(
      { conversationId: conversation.id, flowId, stepId: step.id, productIds },
      "Product message sent without products that are no longer sendable",
    )
    // A broadcast or sequence repeats this for every recipient; its per-run
    // analytics already count it, so it never gets an ErrorLog row of its own.
    if (!isBulkSendOrigin(metadata)) {
      await logProviderErrorForChannel(contactInbox.channel, {
        workspaceId: conversation.workspaceId,
        contactId: conversation.contactId,
        sourceId: contactInbox.sourceId,
        error: new Error(
          `Product message sent without ${productIds.length} product(s) that are no longer in the catalog: ${productIds.join(", ")}`,
        ),
      })
    }
  }
  return prepared
}

/** A resolved post, and the step a channel is handed for it. */
type ChannelPostDelivery = {
  prepared: PreparedChannelPostShare
  deliveryStep: SendFlowStepData
}

/**
 * The step a channel is handed for a resolved post, by share mode. The authored
 * step id stays, so analytics still counts the original `sendChannelPost` step.
 * A `textLink` channel gets an ordinary text step (buttons are required by the
 * schema, so the empty list is explicit) and needs no code of its own.
 */
const buildChannelPostDeliveryStep = (
  step: SendChannelPostStepSchema,
  content: PreparedChannelPostShare["content"],
): SendFlowStepData => {
  switch (content.mode) {
    case "nativeMedia":
      return { ...step, externalPostId: content.externalPostId }
    case "textLink":
      return {
        id: step.id,
        ...(step.nodeId ? { nodeId: step.nodeId } : {}),
        stepType: stepTypes.enum.sendText,
        text: content.text,
        buttons: [],
      }
    default:
      return content satisfies never
  }
}

/**
 * A `sendChannelPost` step stores a post id; the post and what is sent for it
 * are resolved here, once, before any Message row exists, so a post that cannot
 * be sent (removed, another inbox's, no link) leaves no phantom message behind.
 * Throws `ChannelPostShareRefusedError`, which the caller's terminal catch
 * records once, in the Error Log, like an unresolvable product message.
 */
async function resolveChannelPostForStep(props: {
  step: SendFlowStepData
  conversation: Pick<ConversationModel, "workspaceId">
  contactInbox: Pick<ContactInboxModel, "channel" | "inboxId">
}): Promise<ChannelPostDelivery | undefined> {
  const { step, conversation, contactInbox } = props
  if (step.stepType !== stepTypes.enum.sendChannelPost) {
    return
  }
  const prepared = await channelPostShareService.prepareOutgoing({
    workspaceId: conversation.workspaceId,
    inboxId: contactInbox.inboxId,
    channel: contactInbox.channel,
    channelPostId: step.channelPostId,
  })
  return {
    prepared,
    deliveryStep: buildChannelPostDeliveryStep(step, prepared.content),
  }
}

export async function sendFlowStep({
  conversationId,
  contactInboxId,
  flowId,
  flowVersionId,
  executedFlowVersionId,
  step,
  trackingContext,
  metadata,
  isBulkBroadcast,
  richResponse,
  quickReplies,
  presetQuickReplies,
  stepQuestion,
  precedesStepQuestion,
  sendFrom,
  sentByUserId,
  commentAnchor,
  appointmentId,
  statusBranches,
  smsDirect,
}: ChatJobSendFlowStep["data"]) {
  const conversation = await conversationService.findByIdWithContactUnscoped({
    id: conversationId,
  })
  if (!conversation) {
    return
  }
  if (
    checkReviewChatJob({
      action: "sendFlowMessage",
      conversation,
    })
  ) {
    return
  }

  const targetContactInbox = await findTargetContactInbox({
    workspaceId: conversation.workspaceId,
    contactId: conversation.contactId,
    contactInboxId,
  })
  if (!targetContactInbox) {
    return
  }
  // The identity the channel send goes to. Normally the run's own contact
  // inbox; for a direct SMS (see `ChatJobSendFlowStep["smsDirect"]`) the
  // contact's phone on the SMS inbox, while the message row stays on the run's
  // contact inbox. Channel rules (policy, limits, formatting) follow it.
  const deliveryContactInbox = smsDirect
    ? toSmsDirectContactInbox(targetContactInbox, smsDirect)
    : targetContactInbox
  const isBulkOutbound = isBulkOutboundMetadata(metadata, isBulkBroadcast)

  // What the job actually carried. `metadata` is the carrier the button
  // encoders read; `commentAnchor` only decides delivery. Note the resolved
  // inbox may differ from the job's `contactInboxId` (see findTargetContactInbox)
  // — and it is the RESOLVED one that gets encoded into button payloads.
  logDiagnostic(
    logger,
    () => ({
      conversationId,
      jobContactInboxId: contactInboxId ?? null,
      resolvedContactInboxId: targetContactInbox.id,
      channel: deliveryContactInbox.channel,
      flowId,
      stepType: step.stepType,
      metadata: metadata ?? null,
      commentAnchor: commentAnchor ?? null,
    }),
    "sendFlowStep: job received",
  )
  // The node's authored channel (used by publish/import validation) is a
  // best-effort declaration — an omnichannel node is reachable from any
  // conversation, so the RESOLVED contact inbox's channel can be narrower
  // than what validation allowed. Re-check against the same policy table
  // here, the one place every step ultimately funnels through before a
  // Message row or channel dispatch happens, so a mismatch is skipped (like
  // any other non-deliverable step) instead of throwing inside the channel's
  // `convertFlowStep` — the outgoing-message handlers no longer swallow an
  // unhandled stepType, they throw.
  if (
    getChannelFlowPolicy(deliveryContactInbox.channel)?.steps[step.stepType] ===
    stepSupport.unsupported
  ) {
    logger.debug(
      {
        conversationId,
        stepId: step.id,
        stepType: step.stepType,
        channel: deliveryContactInbox.channel,
      },
      "Skipping flow step unsupported on the resolved channel",
    )
    return
  }

  if (step.stepType === stepTypes.enum.sendWaTemplateMessage) {
    if (deliveryContactInbox.channel !== channelTypes.enum.whatsapp) {
      return
    }

    try {
      await processWhatsappTemplate({
        conversation,
        contactInbox: targetContactInbox,
        template: {
          id: step.template.id,
          name: step.template.name,
          language: step.template.language,
          params: step.template.params,
        },
        flow: {
          id: flowId,
          versionId: flowVersionId,
          buttons: step?.buttons ?? [],
        },
        step,
        trackingContext,
        metadata,
        isBulkBroadcast,
        sentByUserId,
        statusBranches,
        sendFrom,
      })
    } catch (error) {
      logger.error(
        error,
        `sendFlowStep WhatsApp template error for conversationId: ${conversationId}`,
      )
    }

    return
  }

  if (step.stepType === stepTypes.enum.sendMessengerTemplateMessage) {
    if (deliveryContactInbox.channel !== channelTypes.enum.messenger) {
      return
    }

    try {
      await processMessengerTemplate({
        conversation,
        contactInbox: targetContactInbox,
        template: {
          id: step.template.id,
          name: step.template.name,
          language: step.template.language,
          parameterFormat: step.template.parameterFormat,
          params: step.template.params,
        },
        flow: {
          id: flowId,
          versionId: flowVersionId,
        },
        step,
        trackingContext,
        metadata,
        isBulkBroadcast,
        sentByUserId,
        sendFrom,
      })
    } catch (error) {
      logger.error(
        error,
        `sendFlowStep Messenger template error for conversationId: ${conversationId}`,
      )
    }

    return
  }

  const eventLogData = {
    context: {
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      channel: deliveryContactInbox.channel,
      contactInboxId: targetContactInbox.id,
      inboxId: deliveryContactInbox.inboxId,
      sourceId: deliveryContactInbox.sourceId,
    },
    action: {
      flowId,
      flowVersionId,
    },
    metadata,
    stepId: step.id,
    nodeId: step.nodeId,
  }

  // getUserData produces an outgoing message through its own handler, so it is
  // deliberately excluded from channel-deliverable steps.
  if (!channelDeliverableStepTypes.includes(step.stepType)) {
    logger.debug(
      {
        conversationId,
        flowId,
        flowVersionId,
        stepId: step.id,
        stepType: step.stepType,
      },
      "Skipping non-deliverable flow step",
    )
    return
  }

  // The node's authored channel is not enforced at runtime (see above), so a
  // card can carry more buttons than the resolved channel's API takes (a
  // 5-button LINE card reaching a 3-button Messenger contact) and be rejected
  // whole. Cut card buttons here, once, to that channel's policy limit. Text
  // and media step buttons are left to each integration, which already
  // handles the overflow (see `clampCardButtonsToChannel`).
  const cardClamped = clampCardButtonsToChannel(
    step as SendFlowStepData,
    deliveryContactInbox.channel,
  )
  if (cardClamped.dropped.length > 0) {
    logger.warn(
      {
        conversationId,
        flowId,
        flowVersionId,
        stepId: step.id,
        stepType: step.stepType,
        channel: deliveryContactInbox.channel,
        dropped: cardClamped.dropped,
      },
      "Dropping card buttons over the resolved channel's card button limit",
    )
  }

  // Same reason for labels: a 64-character Telegram label reaching a channel
  // that takes 20 (Messenger rejects the whole message) is cut to that
  // channel's `limits.buttonLabel`, on the step's buttons and its quick replies.
  const clamped = clampButtonLabelsToChannel(
    cardClamped.step,
    deliveryContactInbox.channel,
  )
  const labelSafeQuickReplies = clampQuickReplyLabelsToChannel(
    quickReplies,
    deliveryContactInbox.channel,
  )
  if (clamped.clamped > 0 || labelSafeQuickReplies.clamped > 0) {
    logger.warn(
      {
        conversationId,
        flowId,
        flowVersionId,
        stepId: step.id,
        stepType: step.stepType,
        channel: deliveryContactInbox.channel,
        buttonLabels: clamped.clamped,
        quickReplyLabels: labelSafeQuickReplies.clamped,
      },
      "Cutting button labels over the resolved channel's label limit",
    )
  }

  // A caption or note the resolved channel cannot carry is dropped for the
  // same reason (see `stripUnsupportedMediaFields`).
  const sendableStep = stripUnsupportedMediaFields(
    clamped.step,
    deliveryContactInbox.channel,
  )

  const postCommentRef = postCommentRefFromMetadata(metadata)

  // Spintax is on here because only channelDeliverableStepTypes reach this
  // point — every string leaf is copy an author wrote for a contact to read.
  // Code- or data-carrying steps (external request, execute JavaScript) resolve
  // through their own handlers and deliberately leave it off.
  const authoredStep = await resolveContactVariablesDeep(
    conversation.contactId,
    sendableStep as typeof step,
    {
      contactInbox: targetContactInbox,
      conversation,
      ...(appointmentId ? { appointmentId } : {}),
      ...(sentByUserId ? { sentByUserId } : {}),
      // A flow a post-comment trigger started renders {{post.*}} and
      // {{comment.*}} for that one comment; any other run renders them empty.
      ...(postCommentRef ? { postComment: postCommentRef } : {}),
    },
    { spintax: true },
  )

  // A collection becomes its product cards for this contact only now, after
  // the variable pass: product names are the store's data, not authored
  // copy, so "{Sale|Hot}" in a name is sent as written. The card links are
  // signed for the contact by the resolver itself.
  const resolvedStep =
    authoredStep.stepType === stepTypes.enum.sendCollection
      ? await resolveCollectionStep({
          workspaceId: conversation.workspaceId,
          contactId: conversation.contactId,
          contactInboxId: targetContactInbox.id,
          step: authoredStep,
        })
      : authoredStep
  if (!resolvedStep) {
    logger.debug(
      { conversationId, flowId, stepId: step.id },
      "Skipping a product collection that matched no product",
    )
    return
  }

  if (isBlankTextCarrierStep(resolvedStep as SendFlowStepData)) {
    logger.warn(
      {
        conversationId,
        flowId,
        flowVersionId,
        stepId: resolvedStep.id,
        stepType: resolvedStep.stepType,
      },
      "Skipping blank text flow step",
    )
    return
  }

  let message: MessageModel | MessageWithAttachments | undefined
  // Set by `sendFlowStepToChannel` once the channel accepted the step.
  const dispatch = { accepted: false }

  try {
    // Before the stored content, so the row stores the real text and post card.
    const channelPostDelivery = await resolveChannelPostForStep({
      step: resolvedStep as SendFlowStepData,
      conversation,
      contactInbox: targetContactInbox,
    })
    const deliveryStep: SendFlowStepData =
      channelPostDelivery?.deliveryStep ?? (resolvedStep as SendFlowStepData)
    const storedContent = resolveStoredStepContent(
      deliveryStep,
      channelPostDelivery?.prepared,
    )
    const preparedProductMessage = await resolveProductMessageForStep({
      step: resolvedStep as SendFlowStepData,
      conversation,
      contactInbox: targetContactInbox,
      flowId,
      metadata,
    })
    const tenantSettings = await resolveTenantSettings({
      workspaceId: conversation.workspaceId,
    })
    const { appUrl, storageUrl } = tenantSettings
    // Call Phone Number buttons get a validated E.164 number (or become inert)
    // and, on channels that cannot dial, the number in their title.
    const stepWithCallButtons = await resolveCallPhoneButtons({
      workspaceId: conversation.workspaceId,
      flowId,
      channel: deliveryContactInbox.channel,
      step: deliveryStep,
    })
    warnUncopyableCopyTextButtons({
      workspaceId: conversation.workspaceId,
      flowId,
      channel: deliveryContactInbox.channel,
      step: stepWithCallButtons,
    })
    // Open Mini App buttons become link buttons first, so everything below
    // (booking signing, the `/go` wrap, every channel encoder) only ever sees
    // `openWebsite`. The Mini App URL is same-origin, so `/go` leaves it alone.
    const {
      step: stepWithMiniAppLinks,
      quickReplies: quickRepliesWithMiniAppLinks,
    } = await resolveMiniAppLinks({
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      contactInboxId: targetContactInbox.id,
      flowId,
      flowVersionId,
      metadata,
      appUrl,
      step: stepWithCallButtons,
      quickReplies: labelSafeQuickReplies.quickReplies,
    })
    const stepWithSignedBookingLinks = await signBookingLinksInStep({
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      contactInboxId: targetContactInbox.id,
      channel: deliveryContactInbox.channel,
      flowId,
      flowVersionId,
      executedFlowVersionId,
      appUrl,
      step: stepWithMiniAppLinks,
    })
    const quickRepliesWithSignedBookingLinks = await signBookingButtonsIfNeeded(
      {
        workspaceId: conversation.workspaceId,
        contactId: conversation.contactId,
        conversationId: conversation.id,
        contactInboxId: targetContactInbox.id,
        channel: deliveryContactInbox.channel,
        flowId,
        flowVersionId,
        executedFlowVersionId,
        stepId: stepWithSignedBookingLinks.id,
        appUrl,
        buttons: quickRepliesWithMiniAppLinks,
      },
    )

    // Runs after the booking signing, not before: the `/booking/picker` URL
    // that step just minted is same-origin and therefore exempt here, which is
    // what keeps its Messenger Extensions webview intact.
    const openLinkProps = {
      workspaceId: conversation.workspaceId,
      appUrl,
      channel: deliveryContactInbox.channel,
    }
    const stepForSend = await wrapOpenLinksInStep({
      ...openLinkProps,
      step: stepWithSignedBookingLinks,
    })
    const quickRepliesForSend = wrapOpenLinkButtonsIfNeeded({
      ...openLinkProps,
      buttons: quickRepliesWithSignedBookingLinks,
    })

    let contentAttributes: (typeof messageModel.$inferInsert)["contentAttributes"] =
      {
        ...storedContent.contentAttributes,
        metadata,
        richResponse,
        stepId: resolvedStep.id,
        nodeId: resolvedStep.nodeId,
        flowId,
        flowVersionId,
        ...(sendFrom === "inbox" ? { [SENT_FROM_INBOX_KEY]: true } : {}),
        ...(isManualSend(sendFrom) ? sentByUserAttributes(sentByUserId) : {}),
        ...(smsDirect ? { [DELIVERY_CHANNEL_KEY]: channelTypes.enum.sms } : {}),
      }

    // The caller's own quick replies (their payloads are not flow buttons) go
    // after the step's, through the same send path as every other quick reply.
    const allQuickReplies = [
      ...(quickRepliesForSend && quickRepliesForSend.length > 0
        ? convertButtonsToTemplate({
            channel: deliveryContactInbox.channel,
            flowId,
            flowVersionId,
            buttons: quickRepliesForSend,
            metadata,
            contactInboxId: targetContactInbox.id,
          })
        : []),
      ...(presetQuickReplies ?? []),
    ]
    const canonicalQuickReplies =
      allQuickReplies.length > 0 ? allQuickReplies : undefined

    const canonicalStepButtons =
      "buttons" in stepForSend && stepForSend.buttons.length > 0
        ? convertButtonsToTemplate({
            channel: deliveryContactInbox.channel,
            flowId,
            flowVersionId,
            buttons: stepForSend.buttons,
            metadata,
            contactInboxId: targetContactInbox.id,
          })
        : []

    const displayButtons = [
      ...canonicalStepButtons,
      ...(canonicalQuickReplies ?? []),
    ]

    if (preparedProductMessage) {
      contentAttributes = {
        ...preparedProductMessage.contentAttributes,
        ...contentAttributes,
      }
    }

    if (displayButtons.length > 0) {
      contentAttributes = {
        type: "template",
        payload: {
          templateType: "button",
          buttons: displayButtons,
        },
        ...contentAttributes,
      }
    }
    if ("cards" in stepForSend && stepForSend.cards.length > 0) {
      contentAttributes = {
        type: "template",
        payload: {
          templateType: "carousel",
          cards: convertCardsToTemplate({
            channel: deliveryContactInbox.channel,
            flowId,
            flowVersionId,
            cards: stepForSend.cards,
            metadata,
            contactInboxId: targetContactInbox.id,
          }),
        },
        ...contentAttributes,
      }
    }

    const isPublicCommentReply = commentAnchor?.replyChannel === "public"
    if (isPublicCommentReply) {
      // Mirrors postPublicCommentReply's shape (comment-automation/index.ts) so
      // this message is recognized as a public comment reply below and routed
      // through sendMessageToChannel's "comment" channel group instead of a
      // normal flow DM. sendComment only reads text + the first attachment and
      // ignores buttons/quick replies/multiple cards — a carousel/button-heavy
      // first step degrades to best-effort text-and-first-attachment, same
      // precedent as the private-reply fix's Messenger-template gap.
      contentAttributes = {
        ...contentAttributes,
        replyToCommentId: commentAnchor.commentId,
      }
    }

    // The comment-automation anchor, stamped in exactly the shape
    // `readCommentAutomationAnchor` expects (`lib/comment-automation-anchor.ts`)
    // so a `flow` reply reports delivery and failures through the same path a
    // `text` reply already does. `replyToCommentId` is part of that shape, so
    // the private branch has to set it too — the public branch already did,
    // above, for its own routing reasons.
    if (commentAnchor?.automationId) {
      contentAttributes = {
        ...contentAttributes,
        replyToCommentId: commentAnchor.commentId,
        commentAutomation: {
          automationId: commentAnchor.automationId,
          replyChannel: commentAnchor.replyChannel,
        },
      }
    }

    const messageInput = {
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      contactInboxId: targetContactInbox.id,
      messageType: messageTypes.enum.outgoing,
      contentType: storedContent.contentType,
      senderType: senderTypes.enum.bot,
      sourceId: null,
      text: storedContent.text ?? preparedProductMessage?.text ?? null,
      contentAttributes,
      createdAt: new Date(),
      ...(isPublicCommentReply ? { type: "comment" as const } : {}),
    }

    // Upload file(s) if any
    const attachmentInputs: Parameters<
      typeof messageService.createWithAttachments
    >[0]["attachments"] = []
    if ("url" in stepForSend) {
      const uploadedFile = await uploadFileFromUrl(
        stepForSend.url,
        `public/space/${conversation.workspaceId}/conversations/${conversation.id}/${createId()}`,
      )
      attachmentInputs.push({
        ...uploadedFile,
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
      })
    } else if ("images" in stepForSend) {
      for (const image of stepForSend.images) {
        const uploadedFile = await uploadFileFromUrl(
          image.url,
          `public/space/${conversation.workspaceId}/conversations/${conversation.id}/${createId()}`,
        )
        attachmentInputs.push({
          ...uploadedFile,
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
        })
      }
    }

    message = attachmentInputs.length
      ? await messageService.createWithAttachments({
          message: messageInput,
          attachments: attachmentInputs,
        })
      : await messageService.create(messageInput)

    message = await resolveMessageAttachmentUrls(message, {
      workspaceId: conversation.workspaceId,
      channel: deliveryContactInbox.channel,
      storageUrl,
    })

    const createdMessage = message
    const trackingInvalidation =
      await conversationService.recordOutboundFlowStep({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        contactInboxId: targetContactInbox.id,
        contactId: targetContactInbox.contactId,
        at: createdMessage.createdAt,
        // An inbox-originated flow send is an agent reply: createOutgoing's
        // producer claim owns the close and the measurement, so the worker
        // must not consume the window first.
        closeHumanReplyWindow: !(
          isManualSend(sendFrom) || isProactiveOutboundMetadata(metadata)
        ),
        lastStep: conversation.currentStep,
        currentStep: resolvedStep.id,
      })
    await Promise.all([
      trackingInvalidation
        ? contactInboxService.invalidateTracking(trackingInvalidation)
        : Promise.resolve(),
      conversationService.invalidate({
        workspaceId: conversation.workspaceId,
        ids: [conversation.id],
      }),
    ])

    const channelSend = isPublicCommentReply
      ? sendMessageToChannel(
          {
            conversation,
            contactInbox: targetContactInbox,
            message,
            quickReplies: canonicalQuickReplies,
            metadata,
            isBulkBroadcast,
            sendFrom,
          },
          0,
          // A rethrow from here lands in this function's own catch, which
          // emits its own `message:failed` for the same send. Without this the
          // failure would be recorded twice.
          true,
        )
      : sendFlowStepToChannel({
          conversation,
          contactInbox: deliveryContactInbox,
          flowId,
          flowVersionId,
          step: stepForSend,
          productMessage: preparedProductMessage?.message,
          metadata,
          richResponse,
          quickReplies: canonicalQuickReplies,
          messageId: message?.id,
          messageCreatedAt: message?.createdAt,
          sendFrom,
          stepQuestion,
          precedesStepQuestion,
          // Comment-anchored private replies are supported on Messenger and
          // Instagram (both variants collapse to the "instagram" channel),
          // which share Meta's comment_id-anchored Send API — defensive
          // re-check in case a resolved contactInboxId ever points at a
          // different channel than the job intended. A "public" anchor never
          // reaches this branch (routed to sendMessageToChannel above
          // instead).
          commentAnchor:
            (deliveryContactInbox.channel === channelTypes.enum.messenger ||
              deliveryContactInbox.channel === channelTypes.enum.instagram) &&
            commentAnchor?.replyChannel === "private"
              ? commentAnchor
              : undefined,
          botSentAnalytics: {
            triggerHandler: "sendFlowStep",
            triggerType: "message_bot_sent_flow",
          },
          dispatch,
        })

    if (!isBulkOutbound) {
      queueMessageCreatedEvent(conversation.workspaceId, message, conversation)
    }

    // The guest webchat widget still needs bulk messages, so this send is
    // never gated on isBulkOutbound.
    const broadcasts: Promise<unknown>[] = []
    if (deliveryContactInbox.channel === channelTypes.enum.webchat) {
      broadcasts.push(
        publishGuestRealtimeEvent(
          {
            workspaceId: conversation.workspaceId,
            guestConversationId: targetContactInbox.sourceId,
          },
          {
            eventType: RealtimeEventType.messageCreated,
            data: message,
          },
        ).catch((error) => {
          logger.error(
            { err: error, workspaceId: conversation.workspaceId },
            "Failed to publish guest realtime event for flow step",
          )
        }),
      )
    }

    const [channelResult] = await Promise.all([channelSend, ...broadcasts])
    const providerMessageId = channelResult.messageIds[0]

    // Twilio's delivery statuses identify the recipient by phone, which has
    // no contact inbox here: remember which message the SID belongs to.
    // Best effort: Twilio has already accepted the text, so a failed write
    // must not settle the send as failed (only its later statuses are lost).
    if (smsDirect && providerMessageId) {
      try {
        await rememberSmsDirectMessage(providerMessageId, {
          workspaceId: conversation.workspaceId,
          contactInboxId: targetContactInbox.id,
        })
      } catch (error) {
        logger.warn(
          {
            err: error,
            workspaceId: conversation.workspaceId,
            providerMessageId,
          },
          "Failed to remember a direct SMS; its delivery statuses will not be matched",
        )
      }
    }

    if (
      message &&
      !isPublicCommentReply &&
      isDeliveredDirectMessage({ message, result: channelResult })
    ) {
      await markConversationReadAfterDelivery({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        inboxId: targetContactInbox.inboxId,
        readAt: message.createdAt,
        silent: isBulkOutbound,
      })
    }

    await emit(messageEventTypeSchema.enum["message:sent"], {
      ...eventLogData,
      action: {
        flowId,
        flowVersionId,
        messageId: message.id,
        sourceId: providerMessageId,
      },
      occurredAt: new Date(),
    })

    // A `flow` comment reply reports delivery the same way a `text` one does.
    // Only the first message of the run can settle it — `markDelivered` is
    // gated on `deliveredAt IS NULL`, so the rest of the flow's steps are
    // no-ops rather than inflating the count.
    await settleCommentAutomationDelivered({
      contentAttributes: message.contentAttributes,
    })

    if (trackingContext) {
      await emit("analytics:dashboard", {
        eventType: "message:bot_received",
        workspaceId: trackingContext.workspaceId,
        conversationId: trackingContext.conversationId,
        channel: deliveryContactInbox.channel,
        inboxId: targetContactInbox.inboxId,
        messageId: trackingContext.messageId,
        occurredAt: new Date(),
        hasResponse: true,
        responseType: trackingContext.responseType,
        routeType: "flow",
        result: "success",
        aiProvider: trackingContext.aiProvider,
        metadata: {
          latency: Date.now() - trackingContext.startTime,
          flowId,
          triggerContext: {
            triggerSource: "worker",
            triggerHandler: "sendFlowStep",
            triggerType: trackingContext.triggerType,
          },
        },
      })
    }
  } catch (error) {
    // The voice caller hung up: not a failed send. The row is removed and
    // nothing is recorded — no `message:failed` (Error Log), no fallback
    // analytics.
    if (isVoiceCallEndedError(error)) {
      await settleFailedOutgoingMessage({
        message,
        conversationId: conversation.id,
        workspaceId: conversation.workspaceId,
        errorMessage: error.message,
        sendFrom,
        silent: isBulkOutbound,
        willRetry: false,
      })
      return
    }
    // The SMS consent gate refused the send: nothing is sent and the flow
    // carries on with the next step. No `message:failed`, no fallback analytics.
    if (isSmsNotOptedInError(error)) {
      await settleSmsNotOptedIn({
        message,
        conversation,
        contactInbox: deliveryContactInbox,
        sendFrom,
        metadata,
        isBulkOutbound,
      })
      return
    }
    const parsedError = await parseSendError(error)

    logger.error(
      error,
      `sendFlowStep error for conversationId: ${conversationId}`,
    )

    // Terminal here; the snapshot is taken before `settleFailedOutgoingMessage` deletes the row.
    // An accepted send never produces `message_failed`.
    if (message && !dispatch.accepted) {
      await recordOutgoingWebhookEvent(
        { conversation, contactInbox: deliveryContactInbox, message },
        { event: "failed", error: parsedError },
      )
    }

    await emit(messageEventTypeSchema.enum["message:failed"], {
      ...eventLogData,
      action: {
        messageId: message?.id ?? "",
        flowId,
      },
      errorData: parsedError,
      // Captured here while the throw is still in hand: `errorData` is a
      // stackless `ParsedError`, so `ErrorLog.stackTrace` has no other source.
      errorStack: resolveStackFrames(error),
      occurredAt: new Date(),
      // Always terminal: this catch swallows the error rather than rethrowing,
      // so the step's BullMQ job completes and nothing re-attempts the send.
      willRetry: false,
    })

    // Kept with its error when a member sent this flow from the Inbox;
    // otherwise removed (the `message:failed` above feeds the Error Log).
    await settleFailedOutgoingMessage({
      message,
      conversationId: conversation.id,
      workspaceId: conversation.workspaceId,
      errorMessage: parsedError.message,
      sendFrom,
      silent: isBulkOutbound,
    })

    // Always terminal here, for the same reason the `message:failed` emit above
    // says so: this catch swallows the error, so nothing will re-attempt the
    // send and flipping the automation's event to `failed` cannot be premature.
    await settleCommentAutomationFailure({
      contentAttributes: message?.contentAttributes,
      errorDetail: parsedError.message,
    })

    if (trackingContext) {
      await emit("analytics:dashboard", {
        eventType: "message:bot_received",
        workspaceId: trackingContext.workspaceId,
        conversationId: trackingContext.conversationId,
        channel: deliveryContactInbox.channel,
        inboxId: targetContactInbox.inboxId,
        messageId: trackingContext.messageId,
        occurredAt: new Date(),
        hasResponse: false,
        responseType: trackingContext.responseType,
        routeType: botMessageRouteTypes.enum.flow,
        result: botMessageResults.enum.fallback,
        aiProvider: trackingContext.aiProvider,
        metadata: {
          latency: Date.now() - trackingContext.startTime,
          flowId,
          fallbackReason:
            botMessageFallbackReasons.enum.handler_error_to_fallback,
          triggerContext: {
            triggerSource: "worker",
            triggerHandler: "sendFlowStep",
            triggerType: `${trackingContext.triggerType}_failed`,
          },
        },
      })
    }
  }
}

export const sendChatMessage = async (
  props: ChatJobSendChatMessage["data"],
) => {
  const {
    conversation,
    contactInbox: targetContactInbox,
    text,
    url,
    quickReplies,
    trackingContext,
    metadata,
    isBulkBroadcast,
    flowOrigin,
  } = props
  if (
    checkReviewChatJob({
      action: "sendChatMessage",
      conversation,
    })
  ) {
    return
  }
  const isBulkOutbound = isBulkOutboundMetadata(metadata, isBulkBroadcast)

  const contactInbox =
    targetContactInbox ??
    (await contactInboxService.findRecentByContactId({
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
    }))
  if (!contactInbox) {
    throw new IntegrationException(
      `sendChatMessage: contact inbox not found for conversation ${conversation.id}`,
    )
  }

  if (!(text || url)) {
    return
  }

  try {
    const { storageUrl } = await resolveTenantSettings({
      workspaceId: conversation.workspaceId,
    })

    let attachmentInput:
      | Parameters<
          typeof messageService.createWithAttachments
        >[0]["attachments"][0]
      | undefined
    let messageText = text

    if (url) {
      try {
        const uploadedFile = await uploadFileFromUrl(
          url,
          `public/space/${conversation.workspaceId}/conversations/${conversation.id}/${createId()}`,
        )
        attachmentInput = {
          ...uploadedFile,
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
        }
      } catch (uploadError) {
        logger.warn(
          {
            conversationId: conversation.id,
            workspaceId: conversation.workspaceId,
            url,
            error: normalizeError(uploadError),
          },
          "sendChatMessage: failed to download media url, falling back to text",
        )
        messageText = [text, url].filter(Boolean).join("\n")
      }
    }

    const messageInput = {
      contactInboxId: contactInbox.id,
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      messageType: "outgoing" as const,
      contentType: "text" as const,
      senderType: "bot" as const,
      sourceId: null,
      text: messageText,
      contentAttributes: {
        metadata,
        ...(flowOrigin
          ? { flowId: flowOrigin.flowId, stepId: flowOrigin.stepId }
          : {}),
        ...(quickReplies && quickReplies.length > 0
          ? {
              type: "template" as const,
              payload: {
                templateType: "button" as const,
                buttons: quickReplies,
              },
            }
          : {}),
      },
      createdAt: new Date(),
    }

    const persistedMessage = attachmentInput
      ? await messageService.createWithAttachments({
          message: messageInput,
          attachments: [attachmentInput],
        })
      : await messageService.create(messageInput)

    const message = await resolveMessageAttachmentUrls(persistedMessage, {
      workspaceId: conversation.workspaceId,
      channel: contactInbox.channel,
      storageUrl,
    })

    const trackingInvalidation =
      await conversationService.recordOutboundMessageActivity({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        contactInboxId: contactInbox.id,
        contactId: contactInbox.contactId,
        at: message.createdAt,
        closeHumanReplyWindow: !isProactiveOutboundMetadata(metadata),
      })
    if (trackingInvalidation) {
      await contactInboxService.invalidateTracking(trackingInvalidation)
    }

    const promises: Promise<unknown>[] = [
      sendMessageToChannel(
        {
          conversation,
          contactInbox,
          message,
          quickReplies,
          metadata,
          isBulkBroadcast,
        },
        0,
        // This function catches every failure below and never rethrows, so no
        // retry follows: the send error must be recorded now.
        false,
      ),
    ]
    if (!isBulkOutbound) {
      queueMessageCreatedEvent(
        conversation.workspaceId,
        message,
        conversation,
        contactInbox.inboxId,
      )
    }

    await Promise.all(promises)

    if (trackingContext) {
      await emit("analytics:dashboard", {
        eventType: "message:bot_received",
        workspaceId: trackingContext.workspaceId,
        conversationId: trackingContext.conversationId,
        channel: contactInbox.channel,
        inboxId: contactInbox.inboxId,
        messageId: trackingContext.messageId,
        occurredAt: new Date(),
        hasResponse: true,
        responseType: trackingContext.responseType,
        routeType:
          trackingContext.responseType ===
          trackingResponseTypes.enum.automated_response
            ? botMessageRouteTypes.enum.flow
            : botMessageRouteTypes.enum.agent,
        result: botMessageResults.enum.success,
        aiProvider: trackingContext.aiProvider,
        metadata: {
          latency: Date.now() - trackingContext.startTime,
          triggerContext: {
            triggerSource: "worker",
            triggerHandler: "sendChatMessage",
            triggerType: trackingContext.triggerType,
          },
        },
      })
    }
  } catch (error) {
    logger.error(
      error,
      `sendChatMessage error for conversationId: ${conversation.id}`,
    )

    if (trackingContext) {
      await emit("analytics:dashboard", {
        eventType: "message:bot_received",
        workspaceId: trackingContext.workspaceId,
        conversationId: trackingContext.conversationId,
        channel: contactInbox.channel,
        inboxId: contactInbox.inboxId,
        messageId: trackingContext.messageId,
        occurredAt: new Date(),
        hasResponse: false,
        responseType: trackingContext.responseType,
        routeType:
          trackingContext.responseType ===
          trackingResponseTypes.enum.automated_response
            ? botMessageRouteTypes.enum.flow
            : botMessageRouteTypes.enum.agent,
        result: botMessageResults.enum.fallback,
        aiProvider: trackingContext.aiProvider,
        metadata: {
          latency: Date.now() - trackingContext.startTime,
          fallbackReason:
            botMessageFallbackReasons.enum.handler_error_to_fallback,
          triggerContext: {
            triggerSource: "worker",
            triggerHandler: "sendChatMessage",
            triggerType: `${trackingContext.triggerType}_failed`,
          },
        },
      })
    }
  }
}
