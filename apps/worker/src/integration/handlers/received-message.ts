import { automatedResponseService } from "@chatbotx.io/automated-response"
import {
  type AdsAttributionHints,
  adsAttributionHints,
  adsConversionService,
  appointmentService,
  buildContext,
  type ChannelPostCommentSettings,
  type ContactInboxTrackingData,
  type ContactInboxWithContact,
  channelPostService,
  commentAutomationService,
  contactActivityService,
  contactInboxPostService,
  contactInboxService,
  contactService,
  conversationService,
  enqueueAdsAttributionRecountForTouches,
  getContactInboxIdentityConflictConstraint,
  hasMessageWebhookSubscribers,
  hasOnDemandProfileApi,
  hasRealAvatar,
  isUnpromotedStandbyCopy,
  messageCleanupService,
  messageService,
  pendingAdClickService,
  queueMessageCreatedEvent,
  queueWorkspaceRealtimeEvent,
  quotaEnforcementService,
  type RecordedCommentOutcome,
  recordProfileRefreshFailure,
  resolveTenantSettings,
  reviewService,
  syncExistingContactIdentity,
  THREAD_CONTROL_DELIVERY_KEY,
  THREAD_CONTROL_STANDBY_DELIVERY,
  threadControlService,
  updateContactFromMessage,
  workspaceService,
} from "@chatbotx.io/business"
import { isAdsEligibleChannel } from "@chatbotx.io/business/ads-conversion/channel-fields"
import {
  resolveIdentityPhoneNumber,
  resolveLastUserInputTracking,
} from "@chatbotx.io/business/contact-inbox"
import {
  finalizeContactProfile,
  normalizeLanguage,
} from "@chatbotx.io/business/contact-locale"
import { isInboundConversationMessage } from "@chatbotx.io/business/contact-profile-rules"
import { toContactInfoCaptureTypes } from "@chatbotx.io/business/detect-contact-info"
import { decodeTrackingLinkRef } from "@chatbotx.io/business/referral"
import type { Transaction } from "@chatbotx.io/database/client"
import {
  type ChannelType,
  type CommentAutomationType,
  type ContactSource,
  type ConversationSourcePostLiveState,
  contactSources,
  type IntegrationType,
  reviewProviderOf,
  supportsPostTracking,
  supportsProfileSnapshot,
} from "@chatbotx.io/database/partials"
import {
  type CreateMessageInput,
  contactInboxRepository,
  createMessageRepository,
  type IMessageRepository,
  type MessageWithAttachments,
} from "@chatbotx.io/database/repositories"
import { contactInboxModel, contactModel } from "@chatbotx.io/database/schema"
import type {
  AttachmentModel,
  ContactInboxModel,
  ContactModel,
  ConversationModel,
  InboxModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import {
  parseAppointmentCancelPostback,
  verifyAppointmentCancelPostback,
} from "@chatbotx.io/encryption"
import { emit } from "@chatbotx.io/event-bus"
import {
  emitChannelOrderCreated,
  emitContactCreated,
  setWebhookExecutionContext,
} from "@chatbotx.io/events"
import { uploader } from "@chatbotx.io/filesystem"
import {
  type ContactInfoCaptureInfoType,
  decodeContactHintQuickReplyPayload,
  decodeFlowlessButtonSource,
  decodeStepInputSkipPostback,
  messageEventTypeSchema,
  stepInputResolutionReasons,
} from "@chatbotx.io/flow-config"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger"
import type { ThreadsAuthValue } from "@chatbotx.io/integration-threads"
import type { TiktokAuthValue } from "@chatbotx.io/integration-tiktok"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  RealtimeEventType,
  routeForConversation,
} from "@chatbotx.io/realtime-protocol"
import { distributedLock, isLockAcquisitionError } from "@chatbotx.io/redis"
import type {
  ChannelPostDetails,
  IncomingAttachment,
  MessageReferral,
} from "@chatbotx.io/sdk"
import {
  type AuthValue,
  contentTypes,
  type EchoOrigin,
  echoOrigins,
  getInboundOrder,
  getStoryReply,
  getWhatsappFlowResponse,
  type IncomingContact,
  type IncomingMessage,
  type MessageLocationEntity,
  type MessageWhatsappFlowResponseEntity,
  messageTypes,
  type ReceivedMessageResult,
  resolveSourceScopedIdentityMatch,
  SdkException,
  type SourceScopedIdentityMatch,
  type SourceScopedIdentityMatchedBy,
  toKeepOriginal,
} from "@chatbotx.io/sdk"
import { createId, isEmailThreadSourceId } from "@chatbotx.io/utils"
import { reviewConversationSourceId } from "@chatbotx.io/utils/conversation"
import { hasGoogleClick } from "@chatbotx.io/utils/google-click"
import {
  isLazyAvatarChannel,
  META_MEDIA_HOSTS,
} from "@chatbotx.io/utils/live-media"
import {
  readChannelMediaBytes,
  requestProviderMedia,
} from "@chatbotx.io/utils/net/channel-media"
import { PAID_AD_REFERRAL_SOURCE } from "@chatbotx.io/utils/referral"
import { storeIncomingImage } from "@chatbotx.io/utils/store-incoming-image"
import {
  buildResolveStepInputJob,
  ChatJobAction,
  chatQueue,
  enqueueStoredImageOptimizations,
  getInboundCartReplyJobId,
  IntegrationJobAction,
  type IntegrationJobDeleteIncomingComment,
  type IntegrationJobMessageReaction,
  type IntegrationJobProcessCommentAutomation,
  type IntegrationJobReceiveComment,
  type IntegrationJobReceiveMessage,
  type IntegrationJobReceiveReview,
  type IntegrationJobUpdateIncomingComment,
  integrationQueue,
  NotificationJobAction,
  notificationQueue,
} from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { acceptIntelligenceMessage } from "../../ai-agent/lib/accept-intelligence-message"
import { ingressConversationLockKey } from "../../lib/ingress-lock"
import { LOCK_CONTENTION_POLICY } from "../../lib/lock-contention-deferral"
import { logger } from "../../lib/logger"
import {
  allIntegrations,
  integrationService,
  isInstagramViaFacebook,
  resolveIntegrationContextFromContactInbox,
} from "../../services/integrations"
import { emitButtonClick, readReceivedButtonClick } from "./button-click"
import { scheduleAdConversationResync } from "./coexist/ad-conversation-resync"
import { isCommentReply, processCommentAutomation } from "./comment-automation"
import type { CommentAutomationChannelType } from "./comment-automation/channel-type"
import { resolveLiveComment } from "./comment-automation/live-comment"
import { runAsMissedCommentReplay } from "./comment-automation/replay-priority"
import {
  downloadCommentMediaAttachment,
  fetchThreadsCommentAttachments,
} from "./comment-media-attachment"
import {
  fillContactProfileDetails,
  getProfileRefreshSource,
  refreshExistingContactProfile,
  shouldFillProfileDetails,
} from "./contact-profile-refresh"
import {
  resolvePostbackButtonLabel,
  resolveStepInputSkipLabel,
  sanitizeFlowAction,
} from "./flow-action"
import { resolveMessageFlowFiles } from "./flow-response-files"
import {
  lookupAndPersistGoogleClick,
  persistNewContactGoogleClick,
} from "./google-click-lookup"
import {
  emitStoredCommerceEvent,
  enrichInboundCommerce,
} from "./inbound-commerce"
import { buildInboundWebhookEvent } from "./inbound-webhook-event"
import { applyIncomingTextUpdate } from "./incoming-message-change"
import {
  awardCommentLeaderboard,
  awardInboundMessageLeaderboard,
  awardReactionLeaderboard,
} from "./leaderboard-sources"
import {
  commentLiveState,
  recordLiveCommentObservation,
  sourcePostLiveStateOf,
} from "./live-comment-observation"
import {
  applyPostCommentSettings,
  countPhoneComment,
  countWebhookComment,
} from "./post-comment-settings"
import {
  claimFirstCommentWinnerBestEffort,
  emitPostCommentTriggersBestEffort,
} from "./post-comment-trigger"
import {
  syncAdLabelsIfAdReferred,
  tagAdReferralOnlyContact,
} from "./sync-ad-labels"
import { recordInboundThreadControl } from "./thread-control-inbound"
import { resolveTiktokAuthorship } from "./tiktok-comment-authorship"
import {
  findTiktokCommentToRecheck,
  rememberTiktokOwnerIdentifier,
  resolveTiktokCommenterIdentity,
  settleTiktokRecheck,
  withholdTiktokComment,
} from "./tiktok-comment-identity"
import { startTiktokWelcomeFlow } from "./tiktok-welcome-flow"

type ContactInboxTracking = ContactInboxTrackingData

type ContactLocation = {
  latitude: number
  longitude: number
}

type ReceivedMessageSystemFieldUpdates = {
  contactInboxTracking: ContactInboxTracking
  contactLocation: ContactLocation | null
}

/** Channels whose comments feed leaderboard "comments" / "liveComments". */
const LEADERBOARD_COMMENT_CHANNELS = new Set<string>([
  "messenger",
  "instagram",
  "tiktok",
  "threads",
])

const correctStoryReplyDirectionForNewContact = (
  message: IncomingMessage | null,
  isNewContact: boolean,
): IncomingMessage | null => {
  const storyReply = getStoryReply(message?.contentAttributes)
  if (
    message &&
    isNewContact &&
    message.messageType === messageTypes.enum.outgoing &&
    storyReply
  ) {
    return { ...message, messageType: messageTypes.enum.incoming }
  }
  return message
}

const APPOINTMENT_CANCEL_FEEDBACK_COPY = {
  en: {
    unavailable:
      "This cancellation link has expired or is no longer available.",
    workspaceInactive:
      "This appointment cannot be cancelled because the workspace is currently inactive.",
  },
  vi: {
    unavailable: "Liên kết hủy lịch đã hết hạn hoặc không còn khả dụng.",
    workspaceInactive: "Không thể hủy lịch vì workspace đang tạm ngưng.",
  },
} as const

type AppointmentCancelFeedbackReason =
  keyof (typeof APPOINTMENT_CANCEL_FEEDBACK_COPY)["en"]

const resolveAppointmentCancelFeedbackText = ({
  reason,
  contactInbox,
  incomingContact,
}: {
  reason: AppointmentCancelFeedbackReason
  contactInbox: ContactInboxModel
  incomingContact: IncomingContact
}) => {
  const language =
    normalizeLanguage(contactInbox.language) ??
    normalizeLanguage(incomingContact.language) ??
    normalizeLanguage(incomingContact.locale) ??
    "en"

  const supportedLanguage: keyof typeof APPOINTMENT_CANCEL_FEEDBACK_COPY =
    language === "vi" ? language : "en"

  return APPOINTMENT_CANCEL_FEEDBACK_COPY[supportedLanguage][reason]
}

export const metaReferralToContactSource = (
  raw?: string | null,
): ContactSource | undefined => {
  switch (raw) {
    case "ADS":
      return contactSources.enum.ads
    case "SHORTLINK":
      return contactSources.enum.botLink
    case "CUSTOMER_CHAT_PLUGIN":
      return contactSources.enum.chatPlugin
    default:
      return
  }
}

/**
 * A Google click is checked first: an m.me `?ref=` carrying it also arrives as
 * a Meta `SHORTLINK` referral, which would otherwise map to `botLink`.
 */
const resolveContactSource = (
  referral: MessageReferral | null | undefined,
  referralSource: string | null | undefined,
): ContactSource =>
  hasGoogleClick(referral)
    ? contactSources.enum.ads
    : (metaReferralToContactSource(referralSource) ??
      contactSources.enum.inboundMessage)

/**
 * A third-party echo (another app's send mirrored back by the channel, as
 * classified by the channel parser via `echoOrigin`) must not open a contact
 * on its own. First-party or unclassified echoes keep the create path so an
 * agent's first outbound thread still appears. Story-reply echoes are also
 * excluded: Meta delivers a customer's first story reply as an echo from the
 * page id, and `correctStoryReplyDirectionForNewContact` flips it to incoming.
 */
const isThirdPartyEcho = (props: {
  message: IncomingMessage | null
  echoOrigin: EchoOrigin | null | undefined
}): boolean =>
  props.echoOrigin === echoOrigins.enum.thirdParty &&
  props.message?.messageType === messageTypes.enum.outgoing &&
  !getStoryReply(props.message.contentAttributes)

type ReceiveMessageProps = IntegrationJobReceiveMessage["data"] & {
  parsedMessage?: ReceivedMessageResult
  smtpRouteLocked?: boolean
  /** BullMQ is running the job again (a failed attempt or a crash): see `buildInboundWebhookEvent`. */
  isJobRetry?: boolean
}

export const receiveMessage = async (
  props: ReceiveMessageProps,
): Promise<{
  message: MessageWithAttachments | null
  conversation: ConversationModel
  postbackAction: string | null
  templateFlowToken: string | null
  quickReplyAction: string | null
  ref?: string | null
  channelType: "instagram" | "instagramFacebook"
  /** The inbox the message arrived on, for analytics attribution. */
  inboxId: string
  /** That inbox's real channel (`channelType` above is an Instagram-flavored legacy value). */
  inboxChannel: string
  /** True for a standby (listen-only) delivery: the caller must run no automation. */
  suppressAutomation: boolean
  /**
   * True when the message is a tap on a step's Skip button. It is resolved on
   * its own (a `resolveStepInput` job), so the caller must not also route its
   * text to the pending challenge as a typed reply.
   */
  stepInputSkipHandled: boolean
  /**
   * The message started (or, on a redelivery, had already started) the TikTok
   * welcome flow, which answers it in place of Keywords and Default Reply.
   */
  welcomeFlowStarted: boolean
  /**
   * The stored copy of a standby delivery, also on a retry (the copy is no
   * longer new but still standby and unpromoted), so account-state work that
   * is not automation (a call-permission answer, an idempotent upsert) is not
   * lost when an earlier attempt failed after the save. `null` otherwise.
   */
  standbyCopy: MessageWithAttachments | null
  /**
   * The thread's "no reply seen" outcome as read when the message arrived (an
   * uncached read, milliseconds old), so a standby echo costs no write on a
   * thread with no watch.
   */
  aiReplyWatchOutcome: ContactInboxModel["aiReplyWatchOutcome"] | null
  /**
   * The Auto send `contactReplied` occurrence of the saved message (also on a
   * retry, when it is no longer new). The caller runs it as the LAST step of
   * the job: a failure then retries only this idempotent store, and never
   * skips the `isNew`-gated work a retry can no longer reach.
   */
  recordConversionOccurrences: () => Promise<void>
  /**
   * The message's outbound webhook event (`message_received`, or `message_sent`
   * for an external echo). Run it right after `recordConversionOccurrences`, as
   * the very last step, for the same reason; it throws for a received message
   * so the job retries.
   */
  recordWebhookEvent: () => Promise<void>
} | null> => {
  setWebhookExecutionContext({ source: "webhook" })

  const { integrationType, integrationIdentifier } = props

  if (!Object.hasOwn(allIntegrations, integrationType)) {
    throw new Error(`Unsupported integration: ${integrationType}`)
  }

  const dbIntegration =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )
  const { inbox, integrationRow } = dbIntegration
  let integration = allIntegrations[integrationType]
  if (!integration) {
    throw new SdkException(
      `No integration registered for channel: ${integrationType}`,
    )
  }
  const isFacebookConnectedInstagram =
    integrationType === "instagram" && isInstagramViaFacebook(integrationRow)
  if (isFacebookConnectedInstagram) {
    integration = allIntegrations.instagramFacebook ?? integration
  }
  const channelType: "instagram" | "instagramFacebook" =
    isFacebookConnectedInstagram ? "instagramFacebook" : "instagram"

  const workspace = await workspaceService.findById({ id: inbox.workspaceId })
  const isWorkspaceActive = workspaceService.isActiveNow(workspace)

  const { storageUrl } = await resolveTenantSettings({
    workspaceId: inbox.workspaceId,
  })
  const ctx = await buildContext({
    workspaceId: inbox.workspaceId,
    integrationType,
    integration: integrationRow,
  })

  const parsedMessage =
    props.parsedMessage ??
    (await integration.runChannelHandler("message", "receiveMessage", {
      ctx,
      data: props,
    }))
  if (!parsedMessage) {
    // A channel parser returns null for a webhook event with nothing to store
    // (e.g. a Zalo `oa_send_template` with no text or attachment). Retrying
    // cannot change that, so drop it instead of failing the job.
    logger.warn(
      { integrationType, inboxId: inbox.id, workspaceId: inbox.workspaceId },
      "Received message has no storable content, skipping",
    )
    return null
  }

  if (inbox.channel === "smtp" && !props.smtpRouteLocked) {
    const routeLockKey = await smtpRouteLockKey(
      inbox.id,
      parsedMessage.contact.sourceId,
    )
    return await distributedLock.runExclusive({
      key: routeLockKey,
      timeoutInSeconds: 300,
      retryTimeoutInSeconds: LOCK_CONTENTION_POLICY.lockWaitSeconds,
      fn: async () =>
        await receiveMessage({
          ...props,
          parsedMessage,
          smtpRouteLocked: true,
        }),
    })
  }

  const {
    message: parsedIncomingMessage,
    contact: incomingContact,
    postbackAction: rawPostbackAction,
    templateFlowToken,
    quickReplyAction: rawQuickReplyAction,
    ref,
    referralSource,
  } = parsedMessage
  // A standby delivery is a listen-only copy of a thread another responder
  // owns: it is stored, but must not start any automation (one early guard
  // instead of per-branch checks; `canAutomate` replaces `isWorkspaceActive`
  // in every automation branch below).
  const threadControl = parsedMessage.threadControl
  const isStandbyDelivery = threadControl?.delivery === "standby"
  // An SMS opt-out keyword (STOP...) is stored but runs no Default Reply,
  // keywords or automation: the carrier handles the acknowledgement. An opt-in
  // keyword (START / YES) is suppressed only when it actually re-subscribes the
  // contact (decided once the consent is applied, below); from an already
  // opted-in contact it is an ordinary message (YES can answer a Get User Data).
  const smsConsent = parsedMessage.smsConsent ?? null
  let suppressAutomation = isStandbyDelivery || smsConsent === "optOut"
  let canAutomate = isWorkspaceActive && !suppressAutomation
  const appointmentCancelToken = suppressAutomation
    ? null
    : parseAppointmentCancelPostback(rawPostbackAction)
  // A Skip tap is resolved by its own job, not as a flow action. Read before
  // `sanitizeFlowAction`, which would drop (and warn about) the payload.
  const stepInputSkipChallengeId =
    decodeStepInputSkipPostback(rawPostbackAction) ??
    decodeStepInputSkipPostback(rawQuickReplyAction)
  const isStepInputSkipTap = stepInputSkipChallengeId !== null
  // A template reply button that names its send but no flow is no flow action:
  // it is read as a click below and routed as a plain message, so it must not
  // reach `sanitizeFlowAction`, which would drop it and warn.
  const flowlessPostbackSource = decodeFlowlessButtonSource(rawPostbackAction)
  const flowlessQuickReplySource =
    decodeFlowlessButtonSource(rawQuickReplyAction)
  let postbackAction = sanitizeFlowAction(
    isStepInputSkipTap || flowlessPostbackSource ? null : rawPostbackAction,
    {
      kind: "postback",
      integrationType,
      integrationIdentifier,
    },
  )
  // A getUserData "Show Hint" tap: the title may be shortened to Meta's
  // 20-character limit, so the full phone/email from the payload becomes the
  // reply text the pending challenge validates and stores.
  const contactHintValue =
    decodeContactHintQuickReplyPayload(rawQuickReplyAction)
  const rawIncomingMessage =
    contactHintValue && parsedIncomingMessage
      ? { ...parsedIncomingMessage, text: contactHintValue }
      : parsedIncomingMessage
  // Messenger's native user_phone_number / user_email quick replies echo the
  // shared value as both the text and the payload. A bare-digit phone number
  // would otherwise decode as a Messenger bare flow ID, so a payload equal to
  // the message text is treated as a typed reply, never a flow action.
  const isValueQuickReply =
    contactHintValue !== null ||
    (rawQuickReplyAction !== null &&
      rawQuickReplyAction === parsedIncomingMessage?.text)
  const quickReplyAction = sanitizeFlowAction(
    isValueQuickReply || isStepInputSkipTap || flowlessQuickReplySource
      ? null
      : rawQuickReplyAction,
    {
      kind: "quickReply",
      integrationType,
      integrationIdentifier,
    },
  )

  // Third-party echoes for a contact this inbox has never seen are dropped
  // before any contact, profile-fetch, or message write. Such tools fan out
  // one echo per recipient; creating a contact for each one costs a Graph
  // profile call plus three inserts and was backing up the queue. The contact
  // is created on their first inbound message instead. The row resolved here
  // is handed to `detectContactAndConversation` so the lookup runs once.
  // Known gap: an echo racing the contact's very first inbound job can miss
  // this lookup and be dropped; that one outgoing row is then never stored.
  const isThirdPartyEchoMessage = isThirdPartyEcho({
    message: rawIncomingMessage,
    echoOrigin: parsedMessage.echoOrigin,
  })
  const existingContactMatch = isThirdPartyEchoMessage
    ? await resolveExistingContactInbox({ inbox, incomingContact })
    : undefined
  if (isThirdPartyEchoMessage && !existingContactMatch) {
    logger.debug(
      {
        inboxId: inbox.id,
        channel: inbox.channel,
        sourceId: incomingContact.sourceId,
        echoAppId: parsedMessage.echoAppId ?? null,
      },
      "Skipping third-party echo for an unknown contact",
    )
    return null
  }

  // Label resolution only reads the raw text (direction correction never
  // changes it) and the workspace, so it can overlap the contact lookup.
  const [detected, postbackButtonLabel] = await Promise.all([
    detectContactAndConversation({
      incomingContact,
      incomingMessage: rawIncomingMessage ?? undefined,
      inbox,
      integrationRow,
      source: resolveContactSource(parsedMessage.referral, referralSource),
      existingContactMatch,
    }),
    resolvePostbackButtonLabel({
      postbackAction,
      buttonTitle: parsedMessage.buttonTitle,
      message: rawIncomingMessage,
      workspaceId: inbox.workspaceId,
    }),
  ])
  if (!detected) {
    throw new SdkException("Unable to resolve contact and conversation")
  }
  const {
    contactInbox,
    conversation: detectedConversation,
    contact,
    isNewContact,
  } = detected
  const conversation: ConversationModel = detectedConversation
  // Zalo and Telegram echo the raw Skip payload as the message text; show the
  // label the contact pressed instead. A no-op for every other tap.
  const stepInputSkipLabel = stepInputSkipChallengeId
    ? await resolveStepInputSkipLabel({
        challengeId: stepInputSkipChallengeId,
        conversation,
        message: rawIncomingMessage,
        buttonTitle: parsedMessage.buttonTitle,
      })
    : null
  const tapButtonLabel = postbackButtonLabel ?? stepInputSkipLabel
  // D3: a tap on a visible flow button is announced as `button_reply` with its
  // label only. Skip taps, contact hints and appointment cancels stay text.
  const isVisibleTap =
    (postbackAction || quickReplyAction) &&
    !appointmentCancelToken &&
    !isValueQuickReply
  const tapTitle = isVisibleTap
    ? postbackButtonLabel ||
      parsedMessage.buttonTitle ||
      (quickReplyAction ? rawIncomingMessage?.text : null)
    : null
  // A new contact's click was already read and saved while creating it; an
  // existing contact's is looked up here (gated, best effort, saved by itself).
  if (!isNewContact && rawIncomingMessage) {
    await lookupAndPersistGoogleClick({
      inbox,
      contactInbox,
      incomingMessage: rawIncomingMessage,
    })
  }
  const directedIncomingMessage = correctStoryReplyDirectionForNewContact(
    rawIncomingMessage,
    isNewContact,
  )
  // A cart or product question is named before the message is saved, so the
  // stored message already carries it. Never blocks the save: see
  // `enrichInboundCommerce`.
  const incomingMessage = await enrichInboundCommerce({
    commerce: parsedMessage.commerce,
    message: markStandbyDelivery(
      tapButtonLabel && directedIncomingMessage
        ? { ...directedIncomingMessage, text: tapButtonLabel }
        : directedIncomingMessage,
      isStandbyDelivery,
    ),
    workspaceId: inbox.workspaceId,
    channel: inbox.channel,
  })
  const systemFieldUpdates = getReceivedMessageSystemFieldUpdates({
    buttonTitle: parsedMessage.buttonTitle || tapButtonLabel,
    message: incomingMessage,
    referral: parsedMessage.referral,
  })

  // Overwrite Contact.phoneNumber/email from message text — every inbound
  // channel. Unconditional: the customer just typed the value, so it's
  // treated as fresher truth than any prior column value.
  //
  // Guarded on messageType !== 'outgoing' so bot/agent-authored text never
  // feeds the libphonenumber extractor (would otherwise false-positive on
  // long order/ticket IDs in templated outbound messages).
  let contactInfoCaptureTypes: ContactInfoCaptureInfoType[] = []
  if (incomingMessage?.text && incomingMessage.messageType !== "outgoing") {
    try {
      const extracted = await updateContactFromMessage({
        contactId: contactInbox.contactId,
        workspaceId: inbox.workspaceId,
        text: incomingMessage.text,
      })
      contactInfoCaptureTypes = toContactInfoCaptureTypes(extracted)
    } catch (error) {
      logger.warn(
        { error, contactId: contactInbox.contactId, channel: inbox.channel },
        "Contact update from message text failed",
      )
    }
  }

  if (incomingMessage && incomingMessage.messageType !== "outgoing") {
    try {
      await contactService.unblockIfBlocked(
        { workspaceId: inbox.workspaceId, id: contactInbox.contactId },
        contact,
      )
    } catch (error) {
      logger.warn(
        { error, contactId: contactInbox.contactId, channel: inbox.channel },
        "Auto-unblock on inbound message failed",
      )
    }
  }

  let createdMessage: MessageWithAttachments | null = null
  let welcomeFlowStarted = false
  let standbyCopy: MessageWithAttachments | null = null
  let recordConversionOccurrences = async (): Promise<void> => undefined
  let recordWebhookEvent = async (): Promise<void> => undefined
  // A routing delivery can carry an ownership observation with NO persistable
  // message (e.g. a Messenger standby postback without a message id). The
  // message-coupled recording below never runs for it, so record the
  // owner/standby transition here instead — otherwise the thread's owner state
  // is left stale (a previously-owned thread would stay locally sendable). The
  // service's guarded write is idempotent on the delivery's own timestamp.
  if (!incomingMessage && threadControl) {
    await recordInboundThreadControl({
      inbox,
      contactInbox,
      conversationId: conversation.id,
      threadControl,
      fallbackOccurredAt: new Date(),
    })
  }
  if (incomingMessage) {
    // An owner delivery unlocks the thread for our automation, so it is
    // recorded BEFORE the message is saved: if the write fails the job
    // rethrows, and the BullMQ retry still sees a new message and runs the
    // automation exactly once (never against a stale standby lock).
    if (threadControl?.delivery === "owner") {
      await recordInboundThreadControl({
        inbox,
        contactInbox,
        conversationId: conversation.id,
        threadControl,
        fallbackOccurredAt: new Date(),
      })
    }

    // Recorded BEFORE the save, like the thread-control write above: a failed
    // write rethrows and the retry still sees a new message. Idempotent, so a
    // duplicate delivery is a no-op.
    if (parsedMessage.channelOrder) {
      await contactActivityService.record({
        entries: [
          {
            activityType: "channelOrderCreated",
            contactId: contactInbox.contactId,
            occurredAt: parsedMessage.channelOrder.createdAt,
            referenceId: inbox.id,
            referenceType: "inbox",
          },
        ],
        workspaceId: inbox.workspaceId,
      })
    }

    // The ad touch is written after the save and only for a new message, so a
    // worker that stops in between would lose the click for good: the retry
    // finds the message stored. Remember the click first; the touch write
    // deletes it, and a repair job logs the ones left behind. Best effort: a
    // failure is logged inside and never stops the message. A redelivery or
    // retry finds the row written again; it is settled right after the save.
    const pendingAdClick =
      parsedMessage.referral &&
      incomingMessage.sourceId &&
      incomingMessage.messageType !== "outgoing"
        ? {
            sourceId: incomingMessage.sourceId,
            referral: parsedMessage.referral,
          }
        : null
    const holdsAd = pendingAdClick
      ? await pendingAdClickService.record({
          workspaceId: inbox.workspaceId,
          contactInboxId: contactInbox.id,
          ...pendingAdClick,
        })
      : false

    const {
      message: newMessage,
      isNew: isNewMessage,
      isExternalEcho,
    } = await saveAndBroadcastMessage({
      inbox,
      contactInbox,
      conversation,
      incomingMessage,
      storageUrl,
      // A Business-AI (Meta AI) reply on standby keeps the conversation
      // unread so a human agent monitors the AI (Integration Guide §5.3).
      keepUnread: threadControl?.ownerRole === "ai_agent",
      echoOrigin: parsedMessage.echoOrigin,
      contactInfoCaptureTypes,
      ...systemFieldUpdates,
    })

    recordWebhookEvent = buildInboundWebhookEvent({
      inbox,
      contactInbox,
      conversation,
      incomingMessage,
      message: newMessage,
      isNew: isNewMessage,
      isJobRetry: props.isJobRetry ?? false,
      isExternalEcho,
      tap: tapTitle ? { title: tapTitle } : undefined,
    })

    // The live touch only runs for a new message, so a stored one (redelivery,
    // or a retry after a worker stopped) logs it here. Deduplicated by the
    // message's key, so a click already logged adds nothing; it removes the row.
    if (pendingAdClick && holdsAd && !isNewMessage) {
      await pendingAdClickService.settleStoredMessage({
        row: {
          workspaceId: inbox.workspaceId,
          contactId: contactInbox.contactId,
          contactInboxId: contactInbox.id,
          channel: contactInbox.channel,
          sourceId: pendingAdClick.sourceId,
          referral: pendingAdClick.referral,
        },
        messageCreatedAt: newMessage.createdAt,
      })
    }

    // After the message is stored, so a failed write never loses the message.
    // Rethrown: the job retries with the same deterministic jobId, the stored
    // message is then a duplicate (not new) and this still runs. Consent
    // writes are idempotent, so applying it again is safe.
    if (smsConsent) {
      try {
        if (smsConsent === "optIn") {
          const consent = await contactService.setSmsOptIn({
            workspaceId: inbox.workspaceId,
            id: contactInbox.contactId,
            value: true,
            source: "keyword",
          })
          if (!consent.previous && consent.current) {
            suppressAutomation = true
            canAutomate = false
          }
        } else {
          // STOP from a phone stops every contact with that phone: a flow may
          // text it from another contact (a Messenger contact's phone number).
          await contactService.recordSmsOptOut({
            workspaceId: inbox.workspaceId,
            contactId: contactInbox.contactId,
            phoneNumber: contactInbox.sourceId,
            source: "keyword",
          })
        }
      } catch (error) {
        logger.error(
          { err: error, contactId: contactInbox.contactId, smsConsent },
          "Failed to record an SMS consent keyword",
        )
        throw error
      }
    }

    if (incomingMessage.messageType !== "outgoing") {
      recordConversionOccurrences = () =>
        recordInboundReplyOccurrence({
          inbox,
          contactInbox,
          message: newMessage,
        })
    }

    // Unlike the flow actions below, this also runs on a redelivery: resolving
    // is idempotent (deduplicated while a job is active, and the challenge
    // claim settles it once), and a Redis failure here fails the job, so the
    // retry sees the stored message and MUST still be able to enqueue it.
    if (stepInputSkipChallengeId && canAutomate) {
      const job = buildResolveStepInputJob({
        conversationId: conversation.id,
        contactInboxId: contactInbox.id,
        challengeId: stepInputSkipChallengeId,
        reason: stepInputResolutionReasons.enum.user_skipped,
        messageId: newMessage.id,
        messageCreatedAt: newMessage.createdAt,
      })
      await integrationQueue.add(job.name, job.data, job.opts)
    }

    // Also runs on a redelivery, for the same reason as the Skip resolution
    // above: a failed enqueue fails the job, and the retry — which sees the
    // stored message as a duplicate and routes nothing — must still start the
    // welcome flow. `conversation` is the snapshot read before the save, which
    // is how the contact's first direct message is told apart.
    if (
      canAutomate &&
      !(isStepInputSkipTap || postbackAction || quickReplyAction) &&
      incomingMessage.messageType === messageTypes.enum.incoming
    ) {
      welcomeFlowStarted = await startTiktokWelcomeFlow({
        conversation,
        message: newMessage,
        inboxChannel: inbox.channel,
        inboxId: inbox.id,
      })
    }

    if (isNewMessage) {
      await awardInboundMessageLeaderboard({
        inbox,
        contactId: contactInbox.contactId,
        message: newMessage,
        referral: parsedMessage.referral,
      })
    }

    if (isNewMessage && incomingMessage.messageType !== "outgoing") {
      await scheduleAdConversationResync({
        workspaceId: inbox.workspaceId,
        conversationId: conversation.id,
        contactInbox,
        referral: parsedMessage.referral ?? contactInbox.referral,
      })
    }

    // Best-effort backfill of a nameless existing contact's profile. No
    // isNewMessage/isNewContact gate; awaited before the flow-action enqueue
    // below so the first automated reply already sees `{{first_name}}`.
    const profileRefreshSource = getProfileRefreshSource({
      channel: inbox.channel as ChannelType,
      incomingMessage,
      contact,
    })
    if (profileRefreshSource) {
      await refreshExistingContactProfile({
        source: profileRefreshSource,
        inbox,
        contactInbox,
        incomingContact,
        contactId: contact.id,
      })
    } else if (
      shouldFillProfileDetails({
        incomingMessage,
        contact,
        contactInbox,
        isNewContact,
        messageCreatedAt: newMessage.createdAt,
      })
    ) {
      // Awaited so the first reply can already use the details.
      await fillContactProfileDetails({
        inbox,
        contactInbox,
        incomingContact,
        contactId: contact.id,
      })
    }

    // The owner delivery of a message we first stored from a standby copy is
    // the one that owns the automation. Its transition is recorded one tick
    // after the standby record (see `supersedesStandbyCopy`) BEFORE the
    // one-shot promotion claim, so a failed write rethrows with the claim
    // unspent and the retry promotes and automates exactly once. The claim is
    // atomic, so concurrent owner redeliveries promote exactly once.
    const isOwnerDeliveryOfStandbyCopy =
      !isNewMessage &&
      threadControl?.delivery === "owner" &&
      isUnpromotedStandbyCopy(newMessage)
    if (isOwnerDeliveryOfStandbyCopy) {
      await recordInboundThreadControl({
        inbox,
        contactInbox,
        conversationId: conversation.id,
        threadControl,
        fallbackOccurredAt: newMessage.createdAt,
        supersedesStandbyCopy: true,
      })
    }
    const isPromotedOwnerDelivery =
      isOwnerDeliveryOfStandbyCopy &&
      (await threadControlService.promoteStandbyDelivery({
        workspaceId: inbox.workspaceId,
        message: newMessage,
      }))

    // A standby delivery is recorded for a new message, and again for a
    // redelivery of a copy still stored as standby and unpromoted: that is
    // how the retry of a failed standby write records it (a clean exact
    // redelivery is a no-op in the service, the thread is already standby).
    // A standby duplicate of a message we hold as owner (the owner copy came
    // first, or it was promoted) must not flip the thread back to standby.
    // Standby never runs automation either way.
    // A delivery that says nothing about ownership (a partner's template echo)
    // is stored only.
    if (
      threadControl?.delivery === "standby" &&
      threadControl.signalsOwnership !== false &&
      (isNewMessage || isUnpromotedStandbyCopy(newMessage))
    ) {
      standbyCopy = newMessage
      await recordInboundThreadControl({
        inbox,
        contactInbox,
        conversationId: conversation.id,
        threadControl,
        fallbackOccurredAt: newMessage.createdAt,
      })
    }

    if (isNewMessage || isPromotedOwnerDelivery) {
      createdMessage = newMessage

      // The only place a tap is counted outside the flow job, whether or not
      // automation runs. A standby copy waits for the owner delivery that
      // promotes it, and an echo is not a tap.
      const flowResponse = templateFlowToken
        ? getWhatsappFlowResponseValues(incomingMessage)
        : null
      const receivedClick =
        !isStandbyDelivery &&
        incomingMessage.messageType !== messageTypes.enum.outgoing
          ? readReceivedButtonClick({
              submittedFlowToken: flowResponse ? templateFlowToken : null,
              flowlessPostbackSource,
              flowlessQuickReplySource,
              // A flow job reports its own tap.
              postbackAction: canAutomate ? null : postbackAction,
              quickReplyAction: canAutomate ? null : quickReplyAction,
            })
          : null
      if (receivedClick) {
        // A failure must not end the gate: a retry finds the message stored and
        // skips it, which would lose the tap's routing, reply and Flow answers.
        try {
          await emitButtonClick({
            conversation,
            contactInbox,
            ...receivedClick,
          })
        } catch (error) {
          logger.warn(
            {
              err: error,
              conversationId: conversation.id,
              contactInboxId: contactInbox.id,
              messageId: newMessage.id,
            },
            "Could not report a button click; the tap is not counted",
          )
        }
      }

      if (appointmentCancelToken) {
        try {
          const payload = await verifyAppointmentCancelPostback(
            rawPostbackAction ?? "",
          )
          postbackAction = null

          if (isWorkspaceActive) {
            const result =
              await appointmentService.cancelAppointmentByToken(payload)
            if (!result.cancellable) {
              await sendAppointmentCancelFeedback({
                conversation,
                contactInbox,
                text: resolveAppointmentCancelFeedbackText({
                  reason: "unavailable",
                  contactInbox,
                  incomingContact,
                }),
              })
            }
          } else {
            await sendAppointmentCancelFeedback({
              conversation,
              contactInbox,
              text: resolveAppointmentCancelFeedbackText({
                reason: "workspaceInactive",
                contactInbox,
                incomingContact,
              }),
            })
          }
        } catch (error) {
          logger.warn(
            {
              error: normalizeError(error),
              conversationId: conversation.id,
              contactInboxId: contactInbox.id,
            },
            "Appointment cancel postback failed",
          )
          await sendAppointmentCancelFeedback({
            conversation,
            contactInbox,
            text: resolveAppointmentCancelFeedbackText({
              reason: "unavailable",
              contactInbox,
              incomingContact,
            }),
          })
        }
      }

      // Resolved once for both flow-response paths below.
      const flowFiles = await resolveMessageFlowFiles({
        message: newMessage,
        storageUrl,
        loadAttachments: async () =>
          (
            await messageService.findWithAttachments({
              id: newMessage.id,
              createdAt: newMessage.createdAt,
              conversationId: conversation.id,
              workspaceId: inbox.workspaceId,
            })
          )?.attachments ?? [],
      })

      if (postbackAction && canAutomate) {
        await automatedResponseService.enqueueFlowAction({
          kind: "postback",
          data: {
            conversationId: conversation,
            contactInboxId: contactInbox,
            action: postbackAction,
            ref,
            messageId: createdMessage?.id,
            payload: {
              waFlowResponse:
                (
                  incomingMessage.contentAttributes as MessageWhatsappFlowResponseEntity
                )?.flowResponse || "",
              ...(flowFiles ? { flowFiles } : {}),
            },
          },
        })
      }

      if (quickReplyAction && canAutomate) {
        await automatedResponseService.enqueueFlowAction({
          kind: "quickReply",
          data: {
            conversationId: conversation,
            contactInboxId: contactInbox,
            action: quickReplyAction,
            ref,
            messageId: createdMessage?.id,
          },
        })
      }

      if (templateFlowToken && canAutomate && flowResponse) {
        await integrationQueue.add(
          IntegrationJobAction.captureTemplateFlowResponse,
          {
            type: IntegrationJobAction.captureTemplateFlowResponse,
            data: {
              workspaceId: conversation.workspaceId,
              conversationId: conversation,
              contactInboxId: contactInbox,
              messageId: createdMessage.id,
              templateFlowToken,
              flowResponse,
              ...(flowFiles ? { flowFiles } : {}),
            },
          },
          { jobId: `template-flow-response-${createdMessage.id}` },
        )
      }

      // Announced once per message, like the flow actions above: a redelivery
      // is not new, and a standby copy fires on its owner delivery. Only when
      // this delivery's channel reported a catalog interaction (never because a
      // stored `contentAttributes` happens to look like one: some channels store
      // caller-supplied attributes). The event is then read back from the saved
      // message, so a promoted standby copy announces the snapshot it was
      // stored with.
      if (canAutomate && parsedMessage.commerce) {
        await emitStoredCommerceEvent(
          parsedMessage.commerce.kind,
          createdMessage.contentAttributes,
          {
            inbox,
            contactInbox,
            conversationId: conversation.id,
            messageId: createdMessage.id,
          },
        )
      }

      // Once, on the delivery that stored the order: never a redelivery, nor a
      // standby copy (`canAutomate`).
      if (isNewMessage && canAutomate && parsedMessage.channelOrder) {
        const { title, amountText } = parsedMessage.channelOrder
        await emitChannelOrderCreated(
          inbox.workspaceId,
          contactInbox.contactId,
          {
            channel: inbox.channel,
            inboxId: inbox.id,
            conversationId: conversation.id,
            messageId: createdMessage.id,
            title,
            amountText,
          },
          contactInbox.id,
        )
      }

      // The same stored cart is the contact's shop cart: the bot answers it
      // with a summary and a CHECK OUT button, once per message.
      if (canAutomate && parsedMessage.commerce?.kind === "cartSent") {
        const cart = getInboundOrder(createdMessage.contentAttributes)
        if (cart) {
          await integrationQueue.add(
            IntegrationJobAction.replyToInboundCart,
            {
              type: IntegrationJobAction.replyToInboundCart,
              data: {
                workspaceId: inbox.workspaceId,
                conversationId: conversation.id,
                contactId: contactInbox.contactId,
                contactInboxId: contactInbox.id,
                messageId: createdMessage.id,
                cart,
              },
            },
            { jobId: getInboundCartReplyJobId(createdMessage.id) },
          )
        }
      }

      // Message echoes (agent replying from the channel's own native UI,
      // e.g. Meta Business Suite, rather than the ChatbotX inbox) never go
      // through `create-message.action.ts`, so "Page" keyword automation
      // must be checked here too — mirrors the enqueue in that action,
      // including its `user &&` gate (see isEchoOfOwnSend).
      if (
        canAutomate &&
        incomingMessage.messageType === "outgoing" &&
        incomingMessage.text
      ) {
        try {
          if (
            !(await isEchoOfOwnSend({
              conversation,
              message: createdMessage,
            }))
          ) {
            await chatQueue.add(ChatJobAction.checkOutboundAutomatedResponse, {
              type: ChatJobAction.checkOutboundAutomatedResponse,
              data: {
                conversation,
                contactInbox,
                message: { id: createdMessage.id, text: incomingMessage.text },
              },
            })
          }
        } catch (error) {
          // Deliberately fail closed: a failed self-send check must not let a
          // bot echo through, or an outbound rule can match its own reply.
          logger.warn(
            {
              err: normalizeError(error),
              conversationId: conversation.id,
              contactInboxId: contactInbox.id,
            },
            "Skipped outbound automated response check after an error",
          )
        }
      }
    }
  }

  // Referral-only events (no message/postback attached — e.g. a
  // `messaging_referrals` webhook on an existing thread) never reach the
  // `if (incomingMessage)` branch above, so `ContactInbox.referral` would
  // otherwise never get persisted for them. `updateTracking` merges the
  // referral jsonb via COALESCE and self-invalidates the tracking cache
  // since no `tx` is passed here. Deliberately does not touch
  // `firstInteractionAt` (last-touch attribution, not a conversation reset).
  // Intentionally left uncaught: a transient failure here must fail the
  // BullMQ job so it retries, otherwise CTM/CTID attribution is silently
  // lost forever and `runRef` below would run without the persisted
  // referral. The jsonb merge is idempotent, so a retry is safe.
  if (!incomingMessage && parsedMessage.referral) {
    let adActivity: { occurredAt: Date }[] = []
    await contactInboxService.updateTracking({
      contactInboxId: contactInbox.id,
      contactId: contactInbox.contactId,
      workspaceId: inbox.workspaceId,
      data: { referral: parsedMessage.referral },
      // Without the provider's time the touch cannot be keyed idempotently.
      referralOccurrence: parsedMessage.occurredAt
        ? {
            occurredAt: parsedMessage.occurredAt,
            eventKey: String(parsedMessage.occurredAt.getTime()),
          }
        : undefined,
      onAdActivity: (entries) => {
        adActivity = entries
      },
    })
    // The touches are committed: messages they can now be credited to are re-derived.
    await enqueueAdsAttributionRecountForTouches({
      workspaceId: inbox.workspaceId,
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
      touches: adActivity,
    })
  }

  // A referral-only ad delivery stores no message, so the label lookup further
  // down skips it; tag the contact with the ad locally instead. Runs before
  // the ref job is enqueued so a ref flow can already see the tag.
  await tagAdReferralOnlyContact({
    canAutomate,
    inbox,
    integrationRow,
    referral: parsedMessage.referral,
    isReferralOnly: !incomingMessage,
    contactInbox: { id: contactInbox.id, contactId: contactInbox.contactId },
  })

  // A tracking-link ref only logs the ad click (no flow runs), so it is not an
  // automation: a standby copy or an SMS keyword still counts the click. The
  // workspace must still be active, as for every other write of this job.
  if (
    ref &&
    (canAutomate || (isWorkspaceActive && decodeTrackingLinkRef(ref) !== null))
  ) {
    await integrationQueue.add(
      IntegrationJobAction.runRef,
      {
        type: IntegrationJobAction.runRef,
        data: {
          conversationId: conversation,
          contactInboxId: contactInbox,
          ref,
          messageId: createdMessage?.id,
          isNewContact,
          occurredAt: (
            createdMessage?.createdAt ??
            parsedMessage.occurredAt ??
            new Date()
          ).toISOString(),
        },
      },
      getAdRefJobOptions({
        contactInboxId: contactInbox.id,
        ref,
        referralSource,
      }),
    )
  }

  // Per-ad labels some channels auto-assign never arrive by webhook, so a newly
  // stored ad-referred message reads them once the message is fully handled.
  await syncAdLabelsIfAdReferred({
    canAutomate,
    inbox,
    integrationRow,
    referral: parsedMessage.referral,
    newMessageType: createdMessage?.messageType,
    sourceId: incomingContact.sourceId,
    listLabels: (requestTimeoutMs) =>
      integration.runChannelHandler("bot", "listLabels", {
        ctx,
        data: { sourceId: incomingContact.sourceId, requestTimeoutMs },
      }),
  })

  return {
    message: createdMessage,
    conversation,
    postbackAction,
    templateFlowToken: templateFlowToken ?? null,
    quickReplyAction,
    ref,
    channelType,
    inboxId: inbox.id,
    inboxChannel: inbox.channel,
    suppressAutomation,
    stepInputSkipHandled: isStepInputSkipTap,
    welcomeFlowStarted,
    standbyCopy,
    aiReplyWatchOutcome: contactInbox.aiReplyWatchOutcome ?? null,
    recordConversionOccurrences,
    recordWebhookEvent,
  }
}

const getReceivedMessageSystemFieldUpdates = (
  parsedMessage: Pick<
    ReceivedMessageResult,
    "buttonTitle" | "message" | "referral"
  >,
): ReceivedMessageSystemFieldUpdates => ({
  contactInboxTracking: getReceivedMessageContactInboxTracking(parsedMessage),
  contactLocation: parseIncomingLocation(parsedMessage.message),
})

const getWhatsappFlowResponseValues = (
  message: IncomingMessage,
): Record<string, unknown> | null =>
  getWhatsappFlowResponse(message.contentAttributes)?.flowResponse ?? null

const getReceivedMessageContactInboxTracking = (
  parsedMessage: Pick<ReceivedMessageResult, "buttonTitle" | "referral">,
): ContactInboxTracking => {
  const tracking: ContactInboxTracking = {}

  if (parsedMessage.referral) {
    tracking.referral = parsedMessage.referral
  }

  if (parsedMessage.buttonTitle) {
    tracking.lastBtnTitle = parsedMessage.buttonTitle
  }

  return tracking
}

const parseIncomingLocation = (
  message?: IncomingMessage | null,
): ContactLocation | null => {
  if (!message) {
    return null
  }

  if (message.messageType === messageTypes.enum.outgoing) {
    return null
  }

  if (message.contentType !== contentTypes.enum.location) {
    return null
  }

  const location = message.contentAttributes as
    | (MessageLocationEntity & {
        lat?: unknown
        long?: unknown
      })
    | undefined
  const latitude = Number(location?.latitude ?? location?.lat)
  const longitude = Number(location?.longitude ?? location?.long)
  if (!(Number.isFinite(latitude) && Number.isFinite(longitude))) {
    return null
  }

  return { latitude, longitude }
}

async function sendAppointmentCancelFeedback(input: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  text: string
}) {
  try {
    await chatQueue.add(ChatJobAction.sendChatMessage, {
      type: ChatJobAction.sendChatMessage,
      data: {
        conversation: input.conversation,
        contactInbox: input.contactInbox,
        text: input.text,
      },
    })
  } catch (error) {
    logger.warn(
      {
        err: normalizeError(error),
        conversationId: input.conversation.id,
        contactInboxId: input.contactInbox.id,
        action: "sendAppointmentCancelFeedback",
      },
      "Failed to send appointment cancel feedback",
    )
  }
}

/**
 * How far back to look for the ChatbotX-side row an echo may be duplicating.
 * The race it covers is sub-second — `updateSourceId` runs right after the
 * channel send returns — so this only needs to be generous, not wide: a
 * longer window would start suppressing genuine agent replies that happen to
 * repeat something the bot said.
 */
const SELF_SENT_ECHO_WINDOW_MS = 2 * 60 * 1000

/** Outgoing rows to compare against — enough to cover a multi-message reply. */
const SELF_SENT_ECHO_LOOKBACK = 10

/**
 * Mirrors the `user &&` gate on the inbox call site
 * (`apps/builder/src/features/messages/actions/create-message.action.ts`):
 * only a message a human agent actually typed may trigger "Page" keyword
 * automation.
 *
 * Echoes are stamped `senderType: "user"` whatever their origin, so a bot send
 * is otherwise indistinguishable from an agent one. Normally the echo is
 * deduped by `sourceId` and never reaches this code, but `updateSourceId`
 * only runs after the channel send returns (`chat/handlers/send-message.ts`)
 * and swallows its errors, so a fast webhook can insert a second row first. On
 * such a miss the bot would run keyword automation over its own text — and,
 * because an outbound rule replies through the same channel, that reply echoes
 * back and can match itself in a loop.
 *
 * Every ChatbotX send persists its Message row *before* hitting the channel,
 * so a recent outgoing row carrying the same text is our own send, not an
 * agent's.
 *
 * The side-effect skip uses `pendingOnly`: the candidate must still have no
 * provider `sourceId`, because an own-send row with one would have deduped the
 * echo before this helper runs, and its text must be non-null so unrelated
 * media rows cannot match through `null === null`.
 */
const isEchoOfOwnSend = async (
  props: {
    conversation: ConversationModel
    message: MessageWithAttachments
  },
  options: { pendingOnly?: boolean } = {},
): Promise<boolean> => {
  const { conversation, message } = props
  const { pendingOnly = false } = options
  const repository = await createMessageRepository()
  const recentOutgoing = await repository.findLastByConversation(
    conversation.id,
    {
      limit: SELF_SENT_ECHO_LOOKBACK,
      messageTypes: ["outgoing"],
      sinceTime: new Date(Date.now() - SELF_SENT_ECHO_WINDOW_MS),
      workspaceId: conversation.workspaceId,
    },
  )

  return recentOutgoing.some(
    (candidate) =>
      candidate.id !== message.id &&
      (pendingOnly
        ? candidate.sourceId === null &&
          isSameOwnSendContent(candidate, message)
        : candidate.text === message.text),
  )
}

/**
 * Content identity between a still-pending own send and an echo. Text sends
 * match on non-null equal text; media sends carry no text, so they match on
 * the attachment file-type signature instead (never on `null === null`, which
 * would pair unrelated media rows).
 */
const isSameOwnSendContent = (
  candidate: MessageWithAttachments,
  message: MessageWithAttachments,
): boolean => {
  if (candidate.text !== null || message.text !== null) {
    return candidate.text !== null && candidate.text === message.text
  }
  const candidateSignature = attachmentSignature(candidate.attachments)
  return (
    candidateSignature !== "" &&
    candidateSignature === attachmentSignature(message.attachments)
  )
}

const attachmentSignature = (
  attachments: Pick<AttachmentModel, "fileType">[],
): string =>
  attachments
    .map((attachment) => attachment.fileType)
    .sort()
    .join(",")

// Creates or updates the message row (deduplicates webhook retries via sourceId),
// updates contactInbox/conversation activity timestamps for new rows,
// broadcasts the realtime event to the UI, and emits `message:received` to trigger flows.
// Shared by `receiveMessage` and `receiveComment`.
/**
 * A standby (listen-only) copy of an inbound message is stored with a marker,
 * so that if the owner delivery of the same message arrives later it can
 * promote the row and run the owner-side work once. Echoes never get an owner
 * copy, so only inbound messages are marked.
 */
const markStandbyDelivery = <T extends IncomingMessage | null | undefined>(
  message: T,
  isStandbyDelivery: boolean,
): T => {
  if (!(message && isStandbyDelivery) || message.messageType === "outgoing") {
    return message
  }
  return {
    ...message,
    contentAttributes: {
      ...message.contentAttributes,
      [THREAD_CONTROL_DELIVERY_KEY]: THREAD_CONTROL_STANDBY_DELIVERY,
    },
  }
}

type SavedMessage = MessageWithAttachments

type SaveMessageResult = {
  message: SavedMessage
  isNew: boolean
  /** A new echo of a send made outside ChatbotX: our own-send matching ran and found nothing (a failed match is never one). */
  isExternalEcho: boolean
}

export type SaveAndBroadcastMessageProps = {
  inbox: InboxModel
  contactInbox: ContactInboxModel
  conversation: ConversationModel
  incomingMessage: IncomingMessage
  contactInboxTracking?: ContactInboxTracking
  contactLocation?: ContactLocation | null
  createdAt?: Date
  /**
   * `createdAt` is the platform's time of the message (a replayed comment), not
   * the time this worker built the row: such a message dated before the
   * conversation's archive does not reopen it.
   */
  isPlatformDated?: boolean
  storageUrl: string
  /**
   * A Business-AI (Meta AI) reply arriving on standby: record its activity but
   * keep the conversation UNREAD so a human agent is nudged to monitor the AI
   * (Business AI Integration Guide §5.3). Suppresses the outgoing-echo
   * mark-read below.
   */
  keepUnread?: boolean
  /** Channel-parser classification of an outgoing echo (who sent it). */
  echoOrigin?: EchoOrigin | null
  /** Phone/email kinds extracted from this inbound message; empty or unset when none. */
  contactInfoCaptureTypes?: ContactInfoCaptureInfoType[]
  /** Comments: whether the commented post was live; unknown leaves the stored value alone. */
  sourcePostLiveState?: ConversationSourcePostLiveState
  /**
   * A comment whose anchor is not a post (a review thread): the contact inbox's
   * "last post comment" pointers (`lastCommentMessageId/At`) are not written.
   */
  commentAnchor?: "review"
}

type MessageInput = CreateMessageInput & {
  type: string
  parentId: string | null
}
type AttachmentInputs = Parameters<
  IMessageRepository["createOrUpdateWithAttachments"]
>[1]

const buildMessageInput = ({
  inbox,
  contactInbox,
  conversation,
  incomingMessage,
  createdAt,
  inbound,
}: SaveAndBroadcastMessageProps & { inbound: boolean }): MessageInput => ({
  id: createId(),
  conversationId: conversation.id,
  contactInboxId: contactInbox.id,
  senderType: inbound ? "contact" : "user",
  workspaceId: inbox.workspaceId,
  sourceId: incomingMessage.sourceId,
  senderId: inbound ? contactInbox.contactId : null,
  messageType: incomingMessage.messageType,
  text: incomingMessage.text,
  contentType: incomingMessage.contentType,
  contentAttributes: {
    ...incomingMessage.contentAttributes,
    _conversationIntelligence: {
      acceptedAt: new Date().toISOString(),
      sourceSentAt: createdAt?.toISOString() ?? null,
      origin: "live",
    },
  },
  type: incomingMessage.type ?? "message",
  parentId: incomingMessage.parentId ?? null,
  createdAt: createdAt ?? new Date(),
})

const buildAttachmentInputs = ({
  incomingMessage,
  workspaceId,
  conversationId,
}: {
  incomingMessage: IncomingMessage
  workspaceId: string
  conversationId: string
}): AttachmentInputs =>
  incomingMessage.attachments?.map(
    ({ isPhotoMessage, optimized, ...attachment }: IncomingAttachment) => ({
      ...attachment,
      workspaceId,
      conversationId,
      keepOriginal: toKeepOriginal({
        fileType: attachment.fileType,
        isPhotoMessage,
      }),
    }),
  ) ?? []

/**
 * Queues the background re-encode of a new message's photos (heavy queue, low
 * priority). Images sent as documents/files are never flagged by the channel,
 * so they keep the sender's original bytes; photos the channel already encoded
 * before their first write need no second pass.
 */
const enqueuePhotoOptimizations = async ({
  incomingMessage,
  message,
  workspaceId,
}: {
  incomingMessage: IncomingMessage
  message: SavedMessage
  workspaceId: string
}): Promise<void> => {
  const photoPaths = new Set(
    incomingMessage.attachments
      ?.filter(
        (attachment) => attachment.isPhotoMessage && !attachment.optimized,
      )
      .map((attachment) => attachment.originPath),
  )
  if (photoPaths.size === 0) {
    return
  }
  await enqueueStoredImageOptimizations(
    message.attachments
      .filter((attachment) => photoPaths.has(attachment.originPath))
      .map((attachment) => ({
        kind: "attachment" as const,
        workspaceId,
        objectKey: attachment.originPath,
        attachmentId: attachment.id,
        attachmentCreatedAt: attachment.createdAt.toISOString(),
        messageCreatedAt: attachment.messageCreatedAt.toISOString(),
      })),
  )
}

const upsertMessage = async ({
  repository,
  messageInput,
  attachmentInputs,
}: {
  repository: IMessageRepository
  messageInput: MessageInput
  attachmentInputs: AttachmentInputs
}): Promise<Omit<SaveMessageResult, "isExternalEcho">> => {
  if (attachmentInputs.length > 0) {
    const { result: message, isNew } =
      await repository.createOrUpdateWithAttachments(
        messageInput,
        attachmentInputs,
      )
    return { message, isNew }
  }

  const { message, isNew } = await repository.createOrUpdate(messageInput)
  return { message: { ...message, attachments: [] }, isNew }
}

const enqueueIncomingNotification = async ({
  workspaceId,
  conversationId,
  message,
}: {
  workspaceId: string
  conversationId: string
  message: SavedMessage
}): Promise<void> => {
  try {
    await notificationQueue.add(
      NotificationJobAction.notifyIncomingMessage,
      {
        type: NotificationJobAction.notifyIncomingMessage,
        data: {
          workspaceId,
          conversationId,
          messageId: message.id,
          messageText: message.text?.slice(0, 140),
          contentType: message.contentType,
          attachmentCount: message.attachments.length,
        },
      },
      { jobId: `notify-incoming-${message.id}` },
    )
  } catch (err) {
    logger.warn({ err }, "Unable to enqueue incoming message notification")
  }
}

const emitMessageReceived = ({
  inbox,
  contactInbox,
  conversationId,
  message,
  inbound,
  isFirstIncomingMessage,
  contactInfoCaptureTypes,
  conversationCreatedAt,
  adsAttributionHints,
}: {
  inbox: InboxModel
  contactInbox: ContactInboxModel
  conversationId: string
  message: SavedMessage
  inbound: boolean
  isFirstIncomingMessage: boolean
  contactInfoCaptureTypes?: ContactInfoCaptureInfoType[]
  conversationCreatedAt: Date
  adsAttributionHints: AdsAttributionHints
}): void => {
  emit(messageEventTypeSchema.enum["message:received"], {
    workspaceId: inbox.workspaceId,
    contactId: contactInbox.contactId,
    contactInboxId: contactInbox.id,
    conversationId,
    channel: inbox.channel,
    inboxId: inbox.id,
    occurredAt: message.createdAt,
    sourceId: message.sourceId ?? undefined,
    origin: inbound ? "inbound" : undefined,
    messageId: message.id,
    isFirstIncomingMessage,
    ...adsAttributionHints,
    contactInfoCapture:
      inbound && contactInfoCaptureTypes?.length
        ? {
            infoTypes: contactInfoCaptureTypes,
            conversationId: message.conversationId,
            conversationCreatedAt: conversationCreatedAt.toISOString(),
          }
        : undefined,
  })
}

/**
 * Stores the Auto send `contactReplied` occurrence of a saved inbound message.
 * It is the LAST thing a job does for the message (the callers run it after all
 * of their other work): it is the one step that can be repeated for an
 * already-stored message, because the message id keys it, so a failure here
 * retries only this, never skipping the `isNew`-gated work a retry can no
 * longer reach.
 */
const recordInboundReplyOccurrence = async (props: {
  inbox: InboxModel
  contactInbox: ContactInboxModel
  message: Pick<SavedMessage, "id" | "createdAt" | "type" | "conversationId">
}): Promise<void> => {
  const { inbox, contactInbox, message } = props
  if (!isAdsEligibleChannel(contactInbox.channel)) {
    return
  }
  await adsConversionService.recordReplyOccurrence({
    workspaceId: inbox.workspaceId,
    contactId: contactInbox.contactId,
    contactInboxId: contactInbox.id,
    message,
    isComment: message.type === "comment",
    // A contact inbox with no incoming message yet (as loaded for this job) has
    // no earlier reply; otherwise ask the stored messages, which is also right
    // on a retry, when the first attempt already advanced the timestamps.
    hasEarlierReply: async () =>
      contactInbox.lastIncomingMessageAt !== null &&
      (await messageService.hasIncomingBefore({
        workspaceId: inbox.workspaceId,
        contactInboxId: contactInbox.id,
        before: message,
        conversationId: message.conversationId,
      })),
  })
}

/**
 * The ad attribution hints of a stored contact message. `contactInbox` is the
 * snapshot loaded before this message was recorded, so its last incoming time
 * is the one before this message. Comments and our own sends carry none.
 */
const resolveAdsAttributionHints = (props: {
  contactInbox: ContactInboxModel
  incomingMessage: IncomingMessage
  message: SavedMessage
  infoTypes: ContactInfoCaptureInfoType[] | undefined
}): AdsAttributionHints => {
  const { contactInbox, incomingMessage, message, infoTypes } = props
  if (!isInboundConversationMessage(incomingMessage)) {
    return {}
  }
  return adsAttributionHints({
    lastIncomingMessageAt: contactInbox.lastIncomingMessageAt,
    messageCreatedAt: message.createdAt,
    infoTypes,
  })
}

const persistMessage = async (
  props: SaveAndBroadcastMessageProps,
): Promise<SaveMessageResult> => {
  const { inbox, contactInbox, conversation, incomingMessage } = props
  const repository = await createMessageRepository()
  const inbound = incomingMessage.messageType !== "outgoing"

  // Computed from the pre-update contactInbox snapshot because outbound sends
  // also set its incoming timestamps, so it cannot reliably infer first inbound
  // interaction after persistNewMessageSideEffects updates tracking.
  const isFirstIncomingMessage =
    inbound && contactInbox.lastIncomingMessageAt === null
  const messageInput = buildMessageInput({ ...props, inbound })
  const attachmentInputs = buildAttachmentInputs({
    incomingMessage,
    workspaceId: inbox.workspaceId,
    conversationId: conversation.id,
  })
  const { message, isNew } = await upsertMessage({
    repository,
    messageInput,
    attachmentInputs,
  })
  if (isNew) {
    await enqueuePhotoOptimizations({
      incomingMessage,
      message,
      workspaceId: inbox.workspaceId,
    })
  }

  let isOwnSendEcho = false
  let canMarkReadByEcho = true
  const isOutgoingDirectMessageEcho =
    !inbound && (incomingMessage.type ?? "message") === "message"

  if (isNew && isOutgoingDirectMessageEcho) {
    try {
      isOwnSendEcho = await isEchoOfOwnSend(
        { conversation, message },
        { pendingOnly: true },
      )
    } catch (err) {
      canMarkReadByEcho = false
      logger.warn(
        {
          err,
          workspaceId: inbox.workspaceId,
          conversationId: conversation.id,
          messageId: message.id,
        },
        "Unable to match outgoing echo to an own send",
      )
    }
  }

  if (isNew && !isOwnSendEcho) {
    await acceptIntelligenceMessage(message)
    await persistNewMessageSideEffects({ ...props, message })

    if (isOutgoingDirectMessageEcho && canMarkReadByEcho && !props.keepUnread) {
      const markReadProps = {
        workspaceId: inbox.workspaceId,
        conversationId: conversation.id,
        inboxId: inbox.id,
        readAt: message.createdAt,
      }
      try {
        await conversationService.markReadByOutbound(markReadProps)
      } catch (err) {
        logger.warn(
          { err, ...markReadProps },
          "markReadByOutbound after an outgoing echo failed",
        )
      }
    }
  }

  if (isNew && !isOwnSendEcho) {
    // The client renders `attachment.url` as-is, so resolve it here: a
    // lazily-ingested attachment is a provider URL that must go through the
    // media proxy (which also stores it), never be hotlinked from `originPath`.
    await queueMessageCreatedEvent(
      inbox.workspaceId,
      await messageService.withResolvedAttachmentUrls(message, {
        channel: contactInbox.channel,
        workspaceId: inbox.workspaceId,
      }),
      conversation,
    )
  }

  if (isNew && inbound) {
    await enqueueIncomingNotification({
      workspaceId: inbox.workspaceId,
      conversationId: conversation.id,
      message,
    })
  }

  if (isNew) {
    emitMessageReceived({
      adsAttributionHints: resolveAdsAttributionHints({
        contactInbox,
        incomingMessage,
        message,
        infoTypes: props.contactInfoCaptureTypes,
      }),
      inbox,
      contactInbox,
      conversationId: conversation.id,
      message,
      inbound,
      isFirstIncomingMessage,
      contactInfoCaptureTypes: props.contactInfoCaptureTypes,
      conversationCreatedAt: conversation.createdAt,
    })
  }

  return {
    message,
    isNew,
    isExternalEcho:
      isNew &&
      isOutgoingDirectMessageEcho &&
      !isOwnSendEcho &&
      canMarkReadByEcho &&
      (await isConfirmedExternalEcho({ inbox, conversation, message })),
  }
}

/**
 * A new outgoing echo the strict own-send match did not claim may still be a
 * send of ours whose row already holds its provider id (a TikTok private
 * reply), so the broad text match must clear it too. Read only when a webhook
 * listens to `message_sent`; any failure counts as "not external" (a missing
 * echo is better than a duplicate).
 */
const isConfirmedExternalEcho = async (props: {
  inbox: Pick<InboxModel, "id" | "workspaceId">
  conversation: ConversationModel
  message: MessageWithAttachments
}): Promise<boolean> => {
  const { inbox, conversation, message } = props
  try {
    return (
      (await hasMessageWebhookSubscribers(
        inbox.workspaceId,
        "sent",
        inbox.id,
      )) && !(await isEchoOfOwnSend({ conversation, message }))
    )
  } catch (err) {
    logger.warn(
      { err, workspaceId: inbox.workspaceId, messageId: message.id },
      "Unable to confirm an echo is not our own send; not announcing it",
    )
    return false
  }
}

const smtpRouteLockKey = async (inboxId: string, sourceAddress: string) => {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(sourceAddress.trim().toLowerCase()),
  )
  const addressHash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
  return `smtp-route:${inboxId}:${addressHash}`
}

// Creates or updates the message row (deduplicates webhook retries via sourceId),
// updates contactInbox/conversation activity timestamps for new rows,
// broadcasts the realtime event to the UI, and emits `message:received` to trigger flows.
// Shared by `receiveMessage` and `receiveComment`.
export const saveAndBroadcastMessage = async (
  props: SaveAndBroadcastMessageProps,
): Promise<SaveMessageResult> => {
  const lockKey = ingressConversationLockKey(props.conversation.id)

  // Serializes the insert → tracking → realtime → notification → event-bus
  // critical section. The repository's msg:upsert dedup lock is taken inside
  // this one, so the catch must verify that the outer lock failed.
  try {
    return await distributedLock.runExclusive({
      key: lockKey,
      timeoutInSeconds: 30,
      retryTimeoutInSeconds: LOCK_CONTENTION_POLICY.lockWaitSeconds,
      fn: () => persistMessage(props),
    })
  } catch (error) {
    // An acquisition failure of this lock degrades to unlocked processing
    // because integration jobs get two attempts and a throw could drop an
    // inbound message. A DB error or the repository's msg:upsert lock failing
    // inside persist must propagate so BullMQ retries: rerunning would repeat
    // the unconditional realtime broadcast. With a sourceId, the rerun hits
    // dedup so notification and emit are skipped; without one, it inserts twice.
    if (!isLockAcquisitionError(error, lockKey)) {
      throw error
    }

    logger.warn(
      { err: error, conversationId: props.conversation.id },
      "Unable to acquire ingress lock for conversation; processing unlocked",
    )
    return await persistMessage(props)
  }
}

/**
 * Only a first-party/unclassified native-app echo is a human reply that closes
 * the waiting window. Third-party app echoes and Business-AI (Meta AI) standby
 * echoes (`keepUnread`) are not the page owner's human agent answering.
 */
const isHumanNativeAppEcho = (props: {
  incomingMessage: IncomingMessage
  keepUnread?: boolean
  echoOrigin?: EchoOrigin | null
}): boolean =>
  props.incomingMessage.messageType === "outgoing" &&
  !props.keepUnread &&
  props.echoOrigin !== echoOrigins.enum.thirdParty

const AD_REF_DEDUPE_MS = 10_000

/**
 * Meta can deliver one ad click twice, as a referral event and again on the
 * customer's message: whichever comes first runs the ref. Only for ads: opening
 * an m.me link again is a new visit and runs its ref every time.
 */
const getAdRefJobOptions = (props: {
  contactInboxId: string
  ref: string
  referralSource: string | null | undefined
}) =>
  props.referralSource === PAID_AD_REFERRAL_SOURCE.meta
    ? {
        deduplication: {
          id: `run-ref-${props.contactInboxId}-${props.ref}`,
          ttl: AD_REF_DEDUPE_MS,
        },
      }
    : undefined

const persistNewMessageSideEffects = async (props: {
  inbox: InboxModel
  contactInbox: ContactInboxModel
  conversation: ConversationModel
  incomingMessage: IncomingMessage
  message: MessageModel
  storageUrl: string
  contactInboxTracking?: ContactInboxTracking
  contactLocation?: ContactLocation | null
  keepUnread?: boolean
  echoOrigin?: EchoOrigin | null
  sourcePostLiveState?: ConversationSourcePostLiveState
  commentAnchor?: "review"
  isPlatformDated?: boolean
}): Promise<void> => {
  const {
    inbox,
    contactInbox,
    conversation,
    incomingMessage,
    message,
    storageUrl,
    isPlatformDated = false,
    contactInboxTracking,
    contactLocation,
    sourcePostLiveState,
    commentAnchor,
  } = props

  const { trackingInvalidation, archivedAt } =
    await conversationService.recordInboundActivity({
      workspaceId: inbox.workspaceId,
      conversationId: conversation.id,
      contactInboxId: contactInbox.id,
      contactId: contactInbox.contactId,
      tracking: {
        ...getMessageActivityTracking({
          incomingMessage,
          message,
          storageUrl,
          commentAnchor,
        }),
        ...contactInboxTracking,
      },
      contactLocation,
      referralEventKey: message.sourceId ?? message.id,
      at: message.createdAt,
      // Contact-authored (DM or comment) — drives the inbox unread rule.
      // Outgoing echoes (agent replies from the native app) must not count.
      ...(incomingMessage.messageType === "outgoing"
        ? { isExternalHumanEcho: isHumanNativeAppEcho(props) }
        : {
            contactRepliedAt: message.createdAt,
            origin: { conversation },
            ...(sourcePostLiveState ? { sourcePostLiveState } : {}),
          }),
    })

  if (trackingInvalidation) {
    await contactInboxService.invalidateTracking(trackingInvalidation)
  }

  // Before the message is announced (realtime, `message:received`): see
  // `reopenOnContactMessage`. Decided on the `archivedAt` the activity write
  // above observed (not the snapshot this handler loaded), as a
  // compare-and-set: a later archive is never undone.
  if (incomingMessage.messageType === messageTypes.enum.incoming) {
    await conversationService.reopenOnContactMessage({
      workspaceId: inbox.workspaceId,
      conversation: { id: conversation.id, archivedAt },
      messageCreatedAt: message.createdAt,
      messageDatedByPlatform: isPlatformDated,
      triggerContext: {
        triggerSource: "worker",
        triggerHandler: "received-message",
        triggerType: "message_received",
      },
    })
  }
}

export const getMessageActivityTracking = (props: {
  incomingMessage: IncomingMessage
  message: MessageModel
  storageUrl: string
  commentAnchor?: "review"
}): ContactInboxTracking => {
  const { incomingMessage, message, storageUrl, commentAnchor } = props
  const tracking: ContactInboxTracking = {
    firstInteractionAt: message.createdAt,
    lastMessageAt: message.createdAt,
  }

  // The pointers mean "the contact's last post comment": a review thread
  // message must not move them.
  if (incomingMessage.type === "comment" && commentAnchor === undefined) {
    tracking.lastCommentMessageId = message.id
    tracking.lastCommentMessageAt = message.createdAt
  }

  if (isInboundConversationMessage(incomingMessage)) {
    tracking.lastIncomingMessageAt = message.createdAt
    // A blank id carries no story: it must not erase the one already stored.
    const storyReply = getStoryReply(incomingMessage.contentAttributes)
    if (storyReply?.id) {
      tracking.lastStoryId = storyReply.id
    }
    Object.assign(
      tracking,
      resolveLastUserInputTracking({
        contentType: incomingMessage.contentType,
        text: incomingMessage.text,
        attachments: incomingMessage.attachments,
        contentAttributes: message.contentAttributes,
        storageUrl,
      }),
    )
  }

  return tracking
}

/** A profile picture is small, and this runs while the comment is handled. */
const COMMENTER_AVATAR_TIMEOUT_MS = 15_000
const COMMENTER_AVATAR_MAX_BYTES = 10 * 1024 * 1024

/**
 * Threads pushes the commenter's profile picture directly on the reply
 * webhook payload (`fromAvatarUrl`) rather than exposing an on-demand
 * profile-lookup API the way Messenger/Instagram do (see
 * `hasOnDemandProfileApi`) — Threads has no endpoint to look up an arbitrary
 * user's profile by id. The URL is re-hosted on the tenant's own storage,
 * matching every other channel's contact avatar (never linked to hotlink
 * Meta's CDN directly, which can expire or rate-limit).
 */
async function downloadCommenterAvatar(props: {
  url: string
  workspaceId: string
  accessToken?: string
  /** The channel's own media hosts: trusted, and the only ones the token goes to. */
  providerHosts?: readonly string[]
}): Promise<string | undefined> {
  const response = await requestProviderMedia({
    accessToken: props.accessToken,
    fail: (failure, cause) =>
      new Error(`Failed to download commenter avatar: ${failure}`, { cause }),
    hosts: props.providerHosts ?? [],
    timeoutMs: COMMENTER_AVATAR_TIMEOUT_MS,
    url: props.url,
  })
  if (!(response.ok && response.body)) {
    response.body?.cancel().catch(() => undefined)
    return
  }

  const stored = await storeIncomingImage({
    uploader,
    key: `public/space/${props.workspaceId}/avatars/${createId()}`,
    bytes: await readChannelMediaBytes(response, COMMENTER_AVATAR_MAX_BYTES),
    mimeType: response.headers.get("content-type") ?? "image/jpeg",
    profile: "avatar",
    acl: "public-read",
  })

  return stored.originPath
}

/**
 * Channels whose public comment reply is not idempotent, so the automation job
 * must never be retried.
 *
 * Threads' `replyToComment` creates a fresh media container per call, and
 * TikTok's `business/comment/reply/create/` takes no client-side key — on both,
 * a retry after a partial failure posts a SECOND visible reply with no id to
 * resume from. That is also why `waitForReplyContainerReady` must not treat an
 * unrecognised container status as fatal: nothing retries behind it.
 *
 * An allowlist rather than a chain of `===`: a channel added without a decision
 * here keeps the default retry policy, which is only safe for a reply the
 * channel deduplicates itself.
 */
const SINGLE_ATTEMPT_COMMENT_AUTOMATION_CHANNELS = new Set<string>([
  "threads",
  "tiktok",
])

// Handles a Facebook fanpage comment (enqueued as `incomingComment` by the
// messenger webhook). Each post maps to one conversation keyed by
// `Conversation.sourceId = postId`; the comment author's PSID identifies the
// contact. Unlike `receiveMessage`, comments only land in the inbox — no
// automated-response/flow pipeline is triggered.
/** How long a finished `processCommentAutomation` job — and so its jobId — is kept. */
const COMMENT_AUTOMATION_JOB_RETENTION_SECONDS = 24 * 60 * 60

/**
 * Live comments processed per second per account. Facebook gets the tighter
 * pace because one comment can fan out into a public reply, a private reply, a
 * like and a hide — four Page-level Graph calls. Instagram Live allows only the
 * private reply, and Meta permits 100 of those per second per account.
 */
const LIVE_COMMENTS_PER_SECOND: Record<string, number> = {
  messenger: 5,
  instagram: 20,
  instagramFacebook: 20,
}

/**
 * How long this live comment's automation job waits for its slot on the
 * account's timeline. Pacing is a protection, not a requirement: if Redis
 * fails the comment is processed immediately rather than dropped.
 */
async function reserveLiveCommentDelay(props: {
  integrationType: string
  integrationIdentifier: string
  commentId: string
}): Promise<number> {
  const perSecond = LIVE_COMMENTS_PER_SECOND[props.integrationType]
  if (!perSecond) {
    return 0
  }
  try {
    const startsAt = await commentAutomationService.reserveLiveCommentWindow({
      channelType: props.integrationType as CommentAutomationType,
      integrationIdentifier: props.integrationIdentifier,
      spanMs: 1000 / perSecond,
    })
    return Math.max(0, startsAt - Date.now())
  } catch (err) {
    logger.warn(
      { err, commentId: props.commentId },
      "receiveComment: failed to reserve live comment pacing slot, processing now",
    )
    return 0
  }
}

/**
 * Facebook's comment lookup: re-hosts a photo/GIF attachment and reports
 * whether the comment was made on a live broadcast. Undefined when the Graph
 * call fails — the comment is still ingested without them.
 */
const lookupMessengerCommentAttachment = async (params: {
  inbox: { workspaceId: string }
  integrationRow: Parameters<typeof buildContext>[0]["integration"]
  commentId: string
}) => {
  const ctx = await buildContext({
    workspaceId: params.inbox.workspaceId,
    integrationType: "messenger",
    integration: {
      ...params.integrationRow,
      auth: params.integrationRow.auth as MessengerAuthValue,
    },
  })
  return await allIntegrations.messenger
    ?.runAction("getCommentAttachment", {
      ctx,
      input: { commentId: params.commentId },
    })
    .catch(() => undefined)
}

export const receiveComment = async (
  props: IntegrationJobReceiveComment["data"],
): Promise<void> => {
  let recordConversionOccurrences = async (): Promise<void> => undefined
  await handleComment(props, (record) => {
    recordConversionOccurrences = record
  })
  // The last step, after every early return of the comment handling: see
  // `recordInboundReplyOccurrence`.
  await recordConversionOccurrences()
}

/**
 * Canary telemetry for a newly stored review-anchored message; never changes
 * the outcome. A root logs whether the reviewer already had a direct
 * conversation (`reviewReviewerMatch`, indirect evidence only); a comment logs
 * `reviewCommentPostAnchorOverlap` when its review key has also been seen as a
 * post, so the same comment may have been stored once through each path
 * (a best-effort signal with expected false positives and negatives, never a
 * rate).
 */
const logReviewSaveTelemetry = async (props: {
  inbox: InboxModel
  contactId: string
  isReviewRoot: boolean
  review: { id: string; providerReviewKey: string }
  commentId: string
}): Promise<void> => {
  const { inbox, review } = props
  try {
    if (props.isReviewRoot) {
      const direct = await conversationService.findDMByContact({
        workspaceId: inbox.workspaceId,
        contactId: props.contactId,
      })
      logger.info(
        {
          event: "reviewReviewerMatch",
          inboxId: inbox.id,
          reviewId: review.id,
          matchedIndependentDirect: direct !== undefined,
        },
        "review root saved",
      )
      return
    }
    const seenAsPost = await channelPostService.existsByExternalId({
      channel: inbox.channel,
      externalPostId: review.providerReviewKey,
      workspaceId: inbox.workspaceId,
    })
    if (seenAsPost) {
      logger.info(
        {
          event: "reviewCommentPostAnchorOverlap",
          inboxId: inbox.id,
          reviewId: review.id,
          commentId: props.commentId,
        },
        "receiveComment: review key also seen as a post",
      )
    }
  } catch (err) {
    logger.warn({ err }, "review telemetry failed")
  }
}

/**
 * A review event of the `ratings` webhook. The review is the root message of
 * its reviewer's thread: an add saves it through `receiveComment` (the one
 * comment pipeline, anchored on the review), an edit updates the stored text
 * like a comment edit (and never creates a message), a removal marks the
 * review deleted and soft-deletes the root like a removed comment.
 */
export const receiveReview = async (
  props: IntegrationJobReceiveReview["data"],
): Promise<void> => {
  setWebhookExecutionContext({ source: "webhook" })
  const { integrationType, integrationIdentifier, review: event } = props

  const { inbox } =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )
  const provider = reviewProviderOf(inbox.channel)
  const logContext = {
    inboxId: inbox.id,
    providerReviewKey: event.providerReviewKey,
    action: event.action,
  }
  if (!provider) {
    logger.warn(
      { event: "reviewEventUnsupportedChannel", ...logContext },
      "review event for a channel without reviews dropped",
    )
    return
  }

  const identity = {
    workspaceId: inbox.workspaceId,
    inboxId: inbox.id,
    providerReviewKey: event.providerReviewKey,
    provider,
  }

  if (event.action === "remove") {
    await reviewService.markDeleted(identity)
    // Admission was checked above; no `origin`, so it is not asked again.
    await deleteIncomingComment({
      integrationType,
      integrationIdentifier,
      commentId: event.providerReviewKey,
    })
    return
  }

  const { createdTime, ...fields } = event.fields ?? {}
  const merged = await reviewService.upsertFromEvent({
    ...identity,
    action: event.action,
    fields: {
      ...fields,
      ...(createdTime !== undefined && {
        providerCreatedAt: new Date(createdTime * 1000),
      }),
    },
  })
  if (!merged) {
    logger.info(
      { event: "reviewEventOnDeletedReview", ...logContext },
      "review event ignored: the review is deleted",
    )
    return
  }

  if (event.action === "edit") {
    await applyIncomingTextUpdate({
      integrationType,
      integrationIdentifier,
      sourceId: event.providerReviewKey,
      newText: merged.text ?? "",
      action: "updateIncomingReview",
      // An edit never creates a message: nothing says whether the root is
      // absent, too old to be scanned, or its update failed.
      onMissing: () =>
        logger.info(
          {
            event: "reviewEditRootNotFound",
            inboxId: inbox.id,
            reviewId: merged.id,
            action: event.action,
          },
          "review edit: root message not found",
        ),
    })
    return
  }

  if (!merged.reviewerExternalId) {
    logger.info(
      { event: "reviewWithoutReviewer", ...logContext, reviewId: merged.id },
      "review add without a reviewer: stored without a thread",
    )
    return
  }
  await receiveComment({
    integrationType,
    integrationIdentifier,
    commentData: {
      commentId: merged.providerReviewKey,
      postId: merged.providerReviewKey,
      fromId: merged.reviewerExternalId,
      fromName: merged.reviewerName ?? undefined,
      fromDisplayName: merged.reviewerName ?? undefined,
      // Built from the merged row, not the event: an add without text after an
      // edit that set it keeps that text.
      message: merged.text ?? "",
      // Internal to the job shape only; `Review.providerCreatedAt` is the
      // provider's date and stays NULL when the event had none.
      createdTime: createdTime ?? Math.floor(Date.now() / 1000),
      anchor: "review",
    },
  })
}

type CommentData = IntegrationJobReceiveComment["data"]["commentData"]
type CommentIntegrationRow = Awaited<
  ReturnType<
    typeof integrationService.identifyInboxAndIntegrationAuthFromIdentifier
  >
>["integrationRow"]

const rehostCommenterAvatar = async (props: {
  commentData: CommentData
  contact: ContactModel
  inbox: InboxModel
  integrationRow: CommentIntegrationRow
  integrationType: IntegrationJobReceiveComment["data"]["integrationType"]
  url: string | undefined
}): Promise<void> => {
  const { commentData, contact, inbox, integrationRow, integrationType, url } =
    props
  // Resolved AFTER the contact, and only when it has no real avatar yet. A
  // sentinel remains replaceable, while a returning commenter with a real
  // avatar skips the download because `buildExistingContactMatch` ignores
  // `incomingContact.avatar`; re-hosting on every comment would orphan one
  // public object per comment.
  if (url && !hasRealAvatar(contact.avatar)) {
    try {
      const avatar = await downloadCommenterAvatar({
        url,
        workspaceId: inbox.workspaceId,
        ...(integrationType === "threads" && {
          accessToken: (integrationRow.auth as ThreadsAuthValue).tokens
            .accessToken,
          providerHosts: META_MEDIA_HOSTS,
        }),
      })
      if (avatar) {
        // Conditional write: a concurrent on-demand avatar job may have stored
        // a real avatar between the hasRealAvatar() guard above and here, so
        // only fill an empty/sentinel avatar and never clobber a real one.
        await contactService.setAvatarIfEmptyOrSentinel({
          workspaceId: inbox.workspaceId,
          contactId: contact.id,
          avatar,
        })
      }
    } catch (err) {
      logger.warn(
        { err, commentId: commentData.commentId },
        "receiveComment: failed to download commenter avatar",
      )
    }
  }
}

const findParentCommentMessageId = async (props: {
  commentData: CommentData
  conversationId: string
  workspaceId: string
}): Promise<string | null> => {
  const { commentData, conversationId, workspaceId } = props
  if (!commentData.parentId) {
    return null
  }
  const repository = await createMessageRepository()
  const parentMessage = await repository.findBySourceId(
    commentData.parentId,
    conversationId,
    workspaceId,
    new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
  )
  return parentMessage?.id ?? null
}

const resolveCommentAttachments = async (props: {
  commentData: CommentData
  inbox: InboxModel
  integrationRow: CommentIntegrationRow
  integrationType: IntegrationJobReceiveComment["data"]["integrationType"]
  messengerCommentLookup: Awaited<
    ReturnType<typeof lookupMessengerCommentAttachment>
  >
  tiktokIdentity: Awaited<ReturnType<typeof resolveTiktokCommenterIdentity>>
}): Promise<IncomingAttachment[]> => {
  const {
    commentData,
    inbox,
    integrationRow,
    integrationType,
    messengerCommentLookup,
    tiktokIdentity,
  } = props
  let attachments: IncomingAttachment[] = []
  if (integrationType === "messenger") {
    if (messengerCommentLookup?.attachment) {
      attachments = [messengerCommentLookup.attachment]
    } else if (commentData.videoUrl) {
      // The Graph attachment lookup re-hosts photos and GIFs only; a video
      // comment's file arrives solely as the webhook's `video` URL.
      const attachment = await downloadCommentMediaAttachment({
        url: commentData.videoUrl,
        channel: integrationType,
        workspaceId: inbox.workspaceId,
        integrationId: integrationRow.id,
        commentId: commentData.commentId,
      })
      attachments = attachment ? [attachment] : []
    }
  } else if (integrationType === "threads") {
    attachments = await fetchThreadsCommentAttachments({
      workspaceId: inbox.workspaceId,
      commentId: commentData.commentId,
      integrationRow,
    })
  } else if (tiktokIdentity?.imageUrl) {
    // Logged until a live response settles whether GIF comments carry one.
    logger.info(
      { commentId: commentData.commentId, imageUrl: tiktokIdentity.imageUrl },
      "receiveComment: TikTok comment has an image",
    )
    const attachment = await downloadCommentMediaAttachment({
      url: tiktokIdentity.imageUrl,
      channel: integrationType,
      workspaceId: inbox.workspaceId,
      integrationId: integrationRow.id,
      commentId: commentData.commentId,
    })
    attachments = attachment ? [attachment] : []
  }

  return attachments
}

/**
 * A comment anchored on a review: stored as a message of the review's thread
 * and logged. No post metrics, triggers, post settings or comment automation
 * run for it, and nothing is registered as an ad reply.
 */
const handleReviewComment = async (props: {
  commentData: CommentData
  inbox: InboxModel
  integrationRow: CommentIntegrationRow
  integrationType: IntegrationJobReceiveComment["data"]["integrationType"]
  replay: IntegrationJobReceiveComment["data"]["replay"]
  review: { id: string; providerReviewKey: string }
}): Promise<void> => {
  const {
    commentData,
    inbox,
    integrationRow,
    integrationType,
    replay,
    review,
  } = props
  // Only `receiveReview` sends a comment id equal to a review key.
  const isReviewRoot = commentData.commentId === review.providerReviewKey

  const detected = await detectContactAndConversation({
    incomingContact: {
      sourceId: commentData.fromId,
      sourceConversationId: reviewConversationSourceId(review.id),
      firstName: commentData.fromName,
      displayName: commentData.fromDisplayName,
      sourceUsername: commentData.fromUsername,
    },
    inbox,
    integrationRow,
    source: contactSources.enum.comments,
  })
  if (!detected) {
    throw new SdkException("Unable to resolve contact and conversation")
  }
  const { contactInbox, contact, conversation } = detected

  await rehostCommenterAvatar({
    commentData,
    contact,
    inbox,
    integrationRow,
    integrationType,
    url: commentData.fromAvatarUrl,
  })

  // A review root's id is a Post ID, not a Comment node: the lookup could not
  // describe it.
  const messengerCommentLookup =
    integrationType === "messenger" && !isReviewRoot
      ? await lookupMessengerCommentAttachment({
          inbox,
          integrationRow,
          commentId: commentData.commentId,
        })
      : undefined

  const incomingMessage: IncomingMessage = {
    sourceId: commentData.commentId,
    messageType: messageTypes.enum.incoming,
    text: commentData.message,
    contentType: contentTypes.enum.text,
    type: "comment",
    parentId: await findParentCommentMessageId({
      commentData,
      conversationId: conversation.id,
      workspaceId: inbox.workspaceId,
    }),
    attachments: await resolveCommentAttachments({
      commentData,
      inbox,
      integrationRow,
      integrationType,
      messengerCommentLookup,
      tiktokIdentity: undefined,
    }),
    // A review thread has no post: no `postId` / `channelPostId`.
    contentAttributes: {},
  }

  const { storageUrl } = await resolveTenantSettings({
    workspaceId: inbox.workspaceId,
  })
  const { isNew } = await saveAndBroadcastMessage({
    inbox,
    contactInbox,
    conversation,
    incomingMessage,
    commentAnchor: "review",
    createdAt: replay ? new Date(commentData.createdTime * 1000) : undefined,
    isPlatformDated: Boolean(replay),
    storageUrl,
  })
  if (isNew) {
    await logReviewSaveTelemetry({
      inbox,
      contactId: contact.id,
      isReviewRoot,
      review,
      commentId: commentData.commentId,
    })
  }
}

const handleComment = async (
  props: IntegrationJobReceiveComment["data"],
  onSaved: (recordConversionOccurrences: () => Promise<void>) => void,
): Promise<void> => {
  setWebhookExecutionContext({ source: "webhook" })

  const {
    integrationType,
    integrationIdentifier,
    replay,
    tiktokIdentityRecheck,
  } = props

  // A re-check exists only for a comment whose automation was withheld, and
  // runs on the comment as first delivered. Once another run has settled it
  // (or it was never withheld, as with an old comment the shop un-hides),
  // there is nothing left to do.
  let commentData = props.commentData
  if (tiktokIdentityRecheck) {
    const withheldComment = await findTiktokCommentToRecheck({
      integrationIdentifier,
      commentId: commentData.commentId,
    })
    if (!withheldComment) {
      logger.info(
        { commentId: commentData.commentId, recheck: tiktokIdentityRecheck },
        "receiveComment: TikTok re-check no longer needed",
      )
      return
    }
    commentData = withheldComment
  }

  if (commentData.fromId === integrationIdentifier) {
    logger.info(
      { commentId: commentData.commentId, integrationIdentifier },
      "receiveComment: skipping self-authored comment",
    )
    return
  }

  const { inbox, integrationRow } =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )

  // A comment is anchored on a post, or on a review when its post id is a
  // review key (or the `ratings` webhook said so). A review comment is only
  // stored; everything below is the post path.
  const anchor = await reviewService.findCommentAnchor({
    inbox,
    externalPostId: commentData.postId,
    viaReviewField: commentData.anchor === "review",
  })
  if (anchor.kind === "dropped") {
    logger.info(
      {
        event: anchor.reason,
        inboxId: inbox.id,
        providerReviewKey: commentData.postId,
        action: "comment",
        commentId: commentData.commentId,
      },
      "receiveComment: review comment dropped",
    )
    return
  }
  if (anchor.kind === "review") {
    await handleReviewComment({
      commentData,
      inbox,
      integrationRow,
      integrationType,
      replay,
      review: anchor.review,
    })
    return
  }

  // TikTok's webhook carries no commenter identity at all, so it is fetched
  // before the contact is built. This also settles whether the business wrote
  // the comment: the `fromId === integrationIdentifier` check above cannot,
  // because TikTok reports the commenter as a `unique_identifier` while the
  // integration is keyed by `open_id`.
  const tiktokIdentity =
    integrationType === "tiktok"
      ? await resolveTiktokCommenterIdentity({
          workspaceId: inbox.workspaceId,
          integrationRow: {
            id: integrationRow.id,
            inboxId: integrationRow.inboxId,
            auth: integrationRow.auth as TiktokAuthValue,
          },
          commentId: commentData.commentId,
          videoId: commentData.postId,
        })
      : undefined

  // The `fromId === integrationIdentifier` guard above can never fire on
  // TikTok, because the webhook reports a `unique_identifier` while the
  // integration is keyed by `open_id`. Authorship comes from the lookup's
  // `owner` flag, or — when the lookup returns nothing — from the account's
  // own `unique_identifier`, learned the first time `owner` said so.
  const tiktokAuthorship =
    integrationType === "tiktok"
      ? resolveTiktokAuthorship({
          identity: tiktokIdentity,
          fromId: commentData.fromId,
          ownerUniqueIdentifier: (integrationRow.auth as TiktokAuthValue)
            .metadata?.ownerUniqueIdentifier,
        })
      : undefined

  if (tiktokIdentity?.isOwner) {
    await rememberTiktokOwnerIdentifier({
      integrationRow: {
        id: integrationRow.id,
        auth: integrationRow.auth as TiktokAuthValue,
      },
      workspaceId: inbox.workspaceId,
      uniqueIdentifier: commentData.fromId,
    })
  }

  // An owner comment has nothing left to do, so its mark ends here. For any
  // other known author the mark is cleared only after tracking and the
  // automation enqueue (`settleTiktokRecheckOnce`): a transient failure in
  // between retries with the mark still set, instead of losing the comment's
  // post row, triggers and automation for good.
  const settleTiktokRecheckOnce = async (): Promise<void> => {
    if (tiktokIdentityRecheck && tiktokAuthorship !== "unknown") {
      await settleTiktokRecheck({
        integrationIdentifier,
        commentId: commentData.commentId,
      })
    }
  }

  if (tiktokAuthorship === "owner") {
    await settleTiktokRecheckOnce()
    logger.info(
      { commentId: commentData.commentId, integrationIdentifier },
      "receiveComment: skipping self-authored comment",
    )
    return
  }

  // An unresolved author means "might be our own comment", not "an ordinary
  // commenter whose name we missed". The comment is still ingested (a missing
  // display name beats a missing comment), but the automation is withheld
  // further down and re-checked later. Failing open here would let the
  // account reply to itself — and on TikTok that reply is not idempotent, so
  // the loop it opens cannot be undone by a retry policy.
  const tiktokAuthorshipUnknown = tiktokAuthorship === "unknown"

  // `from.id` is the commenter's ID (PSID for Messenger, Instagram User ID for Instagram);
  // `fromName` is the fallback firstName.
  const incomingContact: IncomingContact = {
    sourceId: commentData.fromId,
    sourceConversationId: commentData.postId,
    firstName:
      tiktokIdentity?.displayName ??
      tiktokIdentity?.username ??
      commentData.fromName,
    displayName: tiktokIdentity?.displayName ?? commentData.fromDisplayName,
    // Instagram only: the handle is the sole way to match an `@mention` in a
    // comment back to a known contact, since its webhook carries no tagged-user
    // ids. Facebook sends no username here and matches on `sourceId` instead.
    // Lowercased because the mention matcher compares exactly and handles are
    // case-insensitive — TikTok's comment lookup returns them as typed.
    sourceUsername:
      tiktokIdentity?.username?.toLowerCase() ?? commentData.fromUsername,
  }

  const commenterAvatarUrl =
    tiktokIdentity?.avatarUrl ?? commentData.fromAvatarUrl

  // Resolved before the contact so a first-time commenter on a live is
  // recorded with the `liveComments` source. Instagram flags a live comment on
  // the webhook itself (`live_comments`); Facebook's is resolved from the
  // attachment lookup. TikTok and Threads have no live comments.
  const messengerCommentLookup =
    integrationType === "messenger"
      ? await lookupMessengerCommentAttachment({
          inbox,
          integrationRow,
          commentId: commentData.commentId,
        })
      : undefined
  const isLiveComment =
    integrationType === "messenger"
      ? await resolveLiveComment({
          integrationId: integrationRow.id,
          postId: commentData.postId,
          lookupLiveState: messengerCommentLookup?.liveState,
          loadStoredLiveStatus: () =>
            channelPostService.findLiveStatus({
              channel: inbox.channel,
              externalPostId: commentData.postId,
              workspaceId: inbox.workspaceId,
            }),
        })
      : commentData.isLive === true

  const detected = await detectContactAndConversation({
    incomingContact,
    inbox,
    integrationRow,
    source: isLiveComment
      ? contactSources.enum.liveComments
      : contactSources.enum.comments,
  })
  if (!detected) {
    throw new SdkException("Unable to resolve contact and conversation")
  }
  const { contactInbox, contact, conversation } = detected

  let channelPostId: string | null = null
  let postCommentSettings: ChannelPostCommentSettings | null = null
  let recordedComment: RecordedCommentOutcome | null = null
  if (supportsPostTracking(inbox.channel)) {
    // Post metadata fetch is best-effort (handled in channelPostService) and a
    // workspace deleted mid-flight is a no-op (resolveForComment returns null).
    // A transient persistence failure MUST propagate so the job retries: the
    // writes are idempotent and this runs before the message insert +
    // automation, so a retry records the relationship exactly once and never
    // double-sends. Matches plan §5 ("errors propagate; retry is idempotent").
    const channel = inbox.channel
    const resolvedPost = await channelPostService.resolveForCommentWithSettings(
      {
        channel,
        workspaceId: inbox.workspaceId,
        inboxId: inbox.id,
        integrationId: integrationRow.id,
        sourceAccountId: integrationIdentifier,
        externalPostId: commentData.postId,
        fetchDetails: async (): Promise<ChannelPostDetails> => {
          // The registry picks the channel's own integration (e.g. Instagram vs
          // Instagram-via-Facebook); the handler returns the neutral shape.
          const { integration, ctx } =
            await resolveIntegrationContextFromContactInbox({
              workspaceId: inbox.workspaceId,
              contactInbox: { channel, inboxId: inbox.id },
            })
          return await integration.runChannelHandler(
            "contact",
            "getPostDetails",
            { ctx, data: { postId: commentData.postId } },
          )
        },
      },
    )
    const postId = resolvedPost?.id ?? null
    channelPostId = postId
    postCommentSettings = resolvedPost?.settings ?? null
    if (postId) {
      await recordLiveCommentObservation({
        channel,
        currentLiveStatus: resolvedPost?.liveStatus,
        externalPostId: commentData.postId,
        inboxId: inbox.id,
        integrationId: integrationRow.id,
        liveState: commentLiveState({
          integrationType,
          isInstagramViaFacebook:
            integrationType === "instagram" &&
            isInstagramViaFacebook(integrationRow),
          isLiveComment,
          lookupLiveState: messengerCommentLookup?.liveState,
        }),
        sourceAccountId: integrationIdentifier,
        workspaceId: inbox.workspaceId,
      })
      // An unresolved author might be the account itself. The post is still
      // resolved above, but tying the commenter to it (the `commentedOnPost`
      // filter, touchpoints, first-comment winner) waits for the re-check run,
      // which goes through this same path once the author is known.
      if (!tiktokAuthorshipUnknown) {
        recordedComment = await contactInboxPostService.recordCommentOutcome({
          workspaceId: inbox.workspaceId,
          inboxId: inbox.id,
          contactInboxId: contactInbox.id,
          postId,
          commentedAt: new Date(commentData.createdTime * 1000),
        })
        // Right away, before the slow steps below: names this comment the winner.
        await claimFirstCommentWinnerBestEffort({
          channelPostId: postId,
          commentId: commentData.commentId,
          contactInboxId: contactInbox.id,
          outcome: recordedComment,
          workspaceId: inbox.workspaceId,
        })
      }
    }
  }

  await rehostCommenterAvatar({
    commentData,
    contact,
    integrationRow,
    integrationType,
    inbox,
    url: commenterAvatarUrl,
  })

  const parentId = await findParentCommentMessageId({
    commentData,
    conversationId: conversation.id,
    workspaceId: inbox.workspaceId,
  })

  const attachments = await resolveCommentAttachments({
    commentData,
    inbox,
    integrationRow,
    integrationType,
    messengerCommentLookup,
    tiktokIdentity,
  })

  const incomingMessage: IncomingMessage = {
    sourceId: commentData.commentId,
    messageType: messageTypes.enum.incoming,
    text: commentData.message,
    contentType: contentTypes.enum.text,
    type: "comment",
    parentId,
    attachments,
    // The commented post id lives on the comment message itself (not on the
    // ContactInbox); the `last_post_id`/`last_commented_post_text` system fields
    // read it back from here via the user's latest comment message.
    // `channelPostId` is the internal `ChannelPost.id` of that post: a manual
    // private reply reads it back from the parent comment to record its source.
    contentAttributes: {
      postId: commentData.postId,
      ...(channelPostId ? { channelPostId } : {}),
      ...(isLiveComment ? { isLiveComment: true } : {}),
    },
  }

  const { storageUrl } = await resolveTenantSettings({
    workspaceId: inbox.workspaceId,
  })

  const { isNew: isNewComment, message: savedComment } =
    await saveAndBroadcastMessage({
      inbox,
      contactInbox,
      conversation,
      incomingMessage,
      sourcePostLiveState: sourcePostLiveStateOf({
        integrationType,
        isLiveComment,
        lookupLiveState: messengerCommentLookup?.liveState,
      }),
      // A replayed comment may be days old and already stored by its webhook.
      // Dating the row at the comment itself puts it where it belongs in the
      // thread, and moves the source-id dedup lookback (24h before `createdAt`
      // up to now) back far enough to find that original row.
      createdAt: replay ? new Date(commentData.createdTime * 1000) : undefined,
      isPlatformDated: Boolean(replay),
      storageUrl,
    })

  onSaved(() =>
    recordInboundReplyOccurrence({
      inbox,
      contactInbox,
      message: savedComment,
    }),
  )

  // Before every early return below, and for a redelivered comment too: the
  // count is guarded by a mark on the stored comment, so it moves once per
  // comment however many times this runs.
  if (channelPostId) {
    await countPhoneComment({
      channelPostId,
      savedComment,
      text: commentData.message,
      workspaceId: inbox.workspaceId,
    })
  }

  // A channel whose platform reports no comment count is counted here, once
  // per stored comment (a mark on the comment). It does not need the post to be
  // tracked per contact: the post is resolved by its root id.
  await countWebhookComment({
    channel: inbox.channel,
    channelPostId,
    externalPostId: commentData.postId,
    inboxId: inbox.id,
    integrationId: integrationRow.id,
    savedComment,
    sourceAccountId: integrationIdentifier,
    workspaceId: inbox.workspaceId,
  })

  // Leaderboard comments/live comments, only for a newly stored comment.
  // `isCommentReply` holds on every listed channel: TikTok normalizes its
  // "no parent" sentinel at the webhook, and a top-level Threads reply's
  // parent is the post itself.
  if (isNewComment && LEADERBOARD_COMMENT_CHANNELS.has(inbox.channel)) {
    await awardCommentLeaderboard({
      inbox,
      contactId: contactInbox.contactId,
      commentId: commentData.commentId,
      externalPostId: commentData.postId,
      channelPostId,
      text: commentData.message,
      isLive: isLiveComment,
      isReply: isCommentReply(
        commentData.parentId,
        commentData.postId,
        commentData.commentId,
      ),
      eventAt: savedComment.createdAt,
    })
  }

  // Deliberately NOT an early return: this job can be retried after the save
  // already committed (a failure in anything below), and a retry always sees
  // `isNew: false`. Returning here would silently drop the auto-reply. The
  // enqueue below is idempotent on its own — `jobId` rejects a duplicate, and
  // completed jobs are retained for a day
  // (`COMMENT_AUTOMATION_JOB_RETENTION_SECONDS`), so a genuine webhook
  // redelivery is a no-op rather than a second reply.
  if (!isNewComment) {
    logger.info(
      { commentId: commentData.commentId, integrationType },
      "receiveComment: comment already stored, re-checking automation enqueue",
    )
  }

  if (tiktokAuthorshipUnknown) {
    logger.warn(
      { commentId: commentData.commentId, integrationIdentifier },
      "receiveComment: TikTok commenter identity unresolved, withholding automation",
    )
    // A missed-comment replay is a one-off run of one automation; it is not
    // re-checked on its own.
    if (!replay) {
      await withholdTiktokComment({ ...props, commentData })
    }
    return
  }

  const workspace = await workspaceService.findById({ id: inbox.workspaceId })
  if (!workspaceService.isActiveNow(workspace)) {
    await settleTiktokRecheckOnce()
    return
  }

  // After the workspace gate and for a live comment only (a replay re-runs one
  // automation over an old comment and must not fire the triggers again).
  if (channelPostId && recordedComment && !replay) {
    await emitPostCommentTriggersBestEffort({
      channelPostId,
      commentId: commentData.commentId,
      commentText: commentData.message ?? null,
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
      conversationId: conversation.id,
      externalPostId: commentData.postId,
      inbox,
      outcome: recordedComment,
      savedComment,
    })
  }

  const channelType = integrationType as CommentAutomationChannelType
  const postOutcome =
    channelPostId && postCommentSettings
      ? await applyPostCommentSettings({
          channelPostId,
          channelType,
          commentId: commentData.commentId,
          contactInbox,
          conversation,
          isReply: isCommentReply(
            commentData.parentId,
            commentData.postId,
            commentData.commentId,
          ),
          isLive: isLiveComment,
          savedComment,
          settings: postCommentSettings,
          text: commentData.message,
          workspaceId: inbox.workspaceId,
        })
      : null

  const automationData: IntegrationJobProcessCommentAutomation["data"] = {
    integrationType,
    integrationIdentifier,
    workspaceId: inbox.workspaceId,
    conversationId: conversation.id,
    contactInboxId: contactInbox.id,
    commentId: commentData.commentId,
    postId: commentData.postId,
    channelPostId: channelPostId ?? undefined,
    parentId: commentData.parentId,
    fromId: commentData.fromId,
    message: commentData.message,
    tags: commentData.tags,
    createdTime: commentData.createdTime,
    isLive: isLiveComment || undefined,
    postHidesComment: postOutcome?.postHidesComment || undefined,
  }

  // A missed-comment replay already runs on the `low` queue, one comment per
  // job, paced by the run that queued it. Running its one automation inline
  // keeps it off the `integration` queue entirely, and the replay marker lowers
  // the priority of everything the automation sends.
  if (replay) {
    await runAsMissedCommentReplay(() =>
      processCommentAutomation({
        ...automationData,
        onlyAutomationId: replay.automationId,
      }),
    )
    return
  }

  const processCommentAutomationJobId = `comment-auto-${commentData.commentId}`
  const existingJob = await integrationQueue.getJob(
    processCommentAutomationJobId,
  )
  if (existingJob && (await existingJob.isFailed())) {
    await existingJob.remove()
  }

  // The jobId only blocks a redelivered webhook while the completed job is
  // still stored. The worker default keeps the last 1,000 completed jobs
  // queue-wide, which one busy live broadcast pushes through in minutes — so
  // this job is kept by age instead, long enough to outlast Meta's retries.
  const jobOptions = {
    jobId: processCommentAutomationJobId,
    removeOnComplete: { age: COMMENT_AUTOMATION_JOB_RETENTION_SECONDS },
    ...(isLiveComment
      ? {
          delay: await reserveLiveCommentDelay({
            integrationType,
            integrationIdentifier,
            commentId: commentData.commentId,
          }),
        }
      : {}),
  }
  await integrationQueue.add(
    IntegrationJobAction.processCommentAutomation,
    {
      type: IntegrationJobAction.processCommentAutomation,
      data: automationData,
    },
    SINGLE_ATTEMPT_COMMENT_AUTOMATION_CHANNELS.has(integrationType)
      ? { ...jobOptions, attempts: 1 }
      : jobOptions,
  )
  await settleTiktokRecheckOnce()
}

// When a commenter edits their comment, sync the new text to the DB
// and broadcast the change to the inbox in real-time.
export const updateIncomingComment = async (
  props: IntegrationJobUpdateIncomingComment["data"],
): Promise<void> =>
  await applyIncomingTextUpdate({
    integrationType: props.integrationType,
    integrationIdentifier: props.integrationIdentifier,
    sourceId: props.commentId,
    newText: props.newText,
    action: "updateIncomingComment",
    onMissing: () =>
      logger.warn(
        { commentId: props.commentId },
        "updateIncomingComment: comment not found",
      ),
  })

// When a commenter deletes their comment, soft-delete it (and any
// child comments) in the DB and broadcast the deletion to the inbox.
export const deleteIncomingComment = async (
  props: IntegrationJobDeleteIncomingComment["data"],
): Promise<void> => {
  const { integrationType, integrationIdentifier, commentId } = props

  const { inbox } =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )

  const repository = await createMessageRepository()
  const deleted = await repository.deleteBySourceId(
    commentId,
    inbox.workspaceId,
    new Date(),
  )

  if (deleted.length === 0) {
    logger.warn({ commentId }, "deleteIncomingComment: comment not found")
    return
  }

  const messageIds = deleted.map((row) => row.id)
  const conversation = await conversationService.findBy({
    where: { id: deleted[0].conversationId, workspaceId: inbox.workspaceId },
  })
  if (!conversation) {
    logger.warn(
      {
        conversationId: deleted[0].conversationId,
        workspaceId: inbox.workspaceId,
      },
      "deleteIncomingComment: conversation not found for realtime route",
    )
  }
  queueWorkspaceRealtimeEvent(inbox.workspaceId, {
    eventType: RealtimeEventType.messageDeleted,
    data: { messageIds },
    route: routeForConversation(conversation),
  })
}

type ContactInboxResolverProps = {
  inbox: InboxModel
  incomingContact: IncomingContact
}

// Ordered identity lookup via the shared fallback contract: sourceId first
// (today's behavior, unchanged — a phone-keyed match never falls through),
// then the scoped user id (e.g. a WhatsApp BSUID), then its parent scoped id
// when present. All columns are backed by unique indexes on (inboxId, …).
export const resolveExistingContactInbox = async ({
  inbox,
  incomingContact,
}: ContactInboxResolverProps) =>
  await resolveSourceScopedIdentityMatch(incomingContact, (where) =>
    contactInboxRepository.findWithContact({
      where: { inboxId: inbox.id, channel: inbox.channel, ...where },
    }),
  )

// When a contact reacts (or removes a reaction) to a DM, record it as an
// activity-type message in the conversation timeline. A reaction only ever
// happens within an existing conversation, so — unlike a real inbound
// message — a reaction from an unrecognized contact is skipped rather than
// creating a new contact, and never consumes MAC quota.
export const processMessageReaction = async (
  props: IntegrationJobMessageReaction["data"],
): Promise<void> => {
  const {
    integrationType,
    integrationIdentifier,
    messageId,
    action,
    emoji,
    contactSourceId,
  } = props

  const { inbox } =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )

  const existingContactMatch = await resolveExistingContactInbox({
    inbox,
    incomingContact: { sourceId: contactSourceId },
  })
  if (!existingContactMatch) {
    logger.warn(
      { contactSourceId, messageId },
      "processMessageReaction: contact not found — skipping",
    )
    return
  }
  const existingContactInbox = existingContactMatch.row

  const conversation = await conversationService.findOrCreate({
    workspaceId: inbox.workspaceId,
    contactId: existingContactInbox.contactId,
    sourceId: null,
  })

  // Deliberately bypasses saveAndBroadcastMessage: reactions do not advance
  // inbound activity or emit message:received, which affects MAC billing.
  const repository = await createMessageRepository()
  const reactionSourceId = `${messageId}-reaction-${action}`
  const reactionText =
    action === "react"
      ? `Reacted${emoji ? ` ${emoji}` : ""}`
      : "Removed a reaction"

  const { message: reactionRow, isNew } = await repository.createOrUpdate({
    id: createId(),
    conversationId: conversation.id,
    contactInboxId: existingContactInbox.id,
    workspaceId: inbox.workspaceId,
    senderType: "contact",
    senderId: existingContactInbox.contactId,
    sourceId: reactionSourceId,
    messageType: messageTypes.enum.activity,
    contentType: contentTypes.enum.text,
    text: reactionText,
    createdAt: new Date(),
  })

  if (isNew) {
    queueMessageCreatedEvent(inbox.workspaceId, reactionRow, conversation)
    await awardReactionLeaderboard({
      inbox,
      contactId: existingContactInbox.contactId,
      reactionSourceId,
      action,
      eventAt: reactionRow.createdAt,
    })
    return
  }

  if (reactionRow.text !== reactionText) {
    const updated = await repository.updateMessageText(
      reactionRow.id,
      inbox.workspaceId,
      reactionText,
      reactionRow.createdAt,
    )
    if (updated) {
      queueWorkspaceRealtimeEvent(inbox.workspaceId, {
        eventType: RealtimeEventType.messageUpdated,
        data: {
          messageId: updated.id,
          newText: reactionText,
          removedAttachment: false,
        },
        route: routeForConversation(conversation),
      })
    }
  }
}

// Shared by the direct-hit path and the unique-violation race recovery below
// (D8): syncs newly-learned identity fields onto the matched row, then
// resolves/opens the conversation.
const resolveIncomingConversation = async (props: {
  contactId: string
  contactInboxId: string
  conversationSourceId: string | null
  channelConversationId?: string | null
  incomingMessage?: IncomingMessage
  inbox: InboxModel
  tx?: Parameters<
    typeof conversationService.resolveEmailThreadConversation
  >[0]["tx"]
}): Promise<ConversationModel> => {
  const {
    contactId,
    contactInboxId,
    conversationSourceId,
    channelConversationId,
    incomingMessage,
    inbox,
    tx,
  } = props
  if (
    conversationSourceId &&
    isEmailThreadSourceId(conversationSourceId) &&
    incomingMessage
  ) {
    return await conversationService.resolveEmailThreadConversation({
      workspaceId: inbox.workspaceId,
      contactId,
      contactInboxId,
      messageSourceId: incomingMessage.sourceId,
      threadSourceIds: incomingMessage.threadSourceIds ?? [],
      threadKey: conversationSourceId.slice("email:".length),
      tx,
    })
  }
  return await conversationService.findOrCreate({
    workspaceId: inbox.workspaceId,
    contactId,
    sourceId: conversationSourceId,
    channelConversationId,
    tx,
  })
}

const buildExistingContactMatch = async (props: {
  inbox: InboxModel
  incomingContact: IncomingContact
  incomingMessage?: IncomingMessage
  conversationSourceId: string | null
  existing: ContactInboxWithContact
  matchedBy: SourceScopedIdentityMatchedBy
}): Promise<{
  contactInbox: ContactInboxModel
  contact: ContactModel
  conversation: ConversationModel
  isNewContact: false
}> => {
  const {
    inbox,
    incomingContact,
    incomingMessage,
    conversationSourceId,
    existing,
    matchedBy,
  } = props
  const { contact, ...contactInbox } = existing

  const identitySync = await syncExistingContactIdentity({
    workspaceId: inbox.workspaceId,
    contact,
    contactInbox,
    incomingContact,
    matchedBy,
  })
  const { contactInbox: syncedContactInbox } = identitySync

  // A channel that reports "follows the business" on the message itself. The
  // write is skipped only when the row in hand already shows the value with a
  // stamp not older than the event; a newer equal event advances the stamp.
  const observedFollows = incomingContact.profileSnapshot?.followsBusiness
  const observedAtIso = incomingContact.profileSnapshot?.observedAt
  if (typeof observedFollows === "boolean") {
    try {
      await contactInboxService.recordFollowsBusiness({
        contactInboxId: syncedContactInbox.id,
        inboxId: inbox.id,
        followsBusiness: observedFollows,
        observedAt: observedAtIso ? new Date(observedAtIso) : new Date(),
        known: syncedContactInbox,
      })
    } catch (error) {
      logger.warn(
        { err: toLogSafeError(error), contactInboxId: syncedContactInbox.id },
        "Storing the follow state from the message failed",
      )
    }
  }

  // The channel identity is the contact's phone: fill an empty phone from it,
  // both when a scoped-id-keyed row later reveals its primary identity and for
  // a contact created before new contacts got their phone. D6 phone
  // transitions are handled atomically inside the business layer. No read (the
  // row is in hand), one guarded UPDATE that only fills an empty phone, and no
  // event (the phone is not customer-provided); skipped once the phone is set,
  // so a redelivery or later message writes nothing.
  let syncedContact = identitySync.contact
  // A newly learned primary identity is `incomingContact.sourceId` itself.
  // Only a phone the contact never had (NULL) is filled: `''` is an older
  // member clear. The UPDATE re-checks the marker and the phone captures.
  const identityPhone =
    typeof syncedContact.phoneNumber === "string" ||
    syncedContact.phoneNumberClearedAt
      ? undefined
      : resolveIdentityPhoneNumber(inbox.channel, incomingContact)
  if (identityPhone) {
    try {
      syncedContact =
        (await contactService.fillEmptyPhoneNumber({
          workspaceId: inbox.workspaceId,
          existing: syncedContact,
          phoneNumber: identityPhone,
        })) ?? syncedContact
    } catch (error) {
      logger.warn(
        {
          err: error,
          contactId: contact.id,
          contactInboxId: syncedContactInbox.id,
        },
        "Contact.phoneNumber fill from the channel identity failed",
      )
    }
  }

  const conversation = await resolveIncomingConversation({
    inbox,
    contactId: syncedContactInbox.contactId,
    contactInboxId: syncedContactInbox.id,
    conversationSourceId,
    channelConversationId: incomingContact.channelConversationId,
    incomingMessage,
  })

  return {
    contactInbox: syncedContactInbox,
    contact: syncedContact,
    conversation,
    isNewContact: false,
  }
}

/**
 * Awaited inside the transaction that creates a brand-new contact, after its contact-inbox and
 * conversation rows and before the transaction commits. Whatever it throws rolls the whole
 * creation back (and the MAC slot is revoked), so nothing is created and no `contactCreated`
 * event is published. An existing contact never reaches it.
 */
export type NewContactHook = (
  tx: Transaction,
  created: { contactId: string; contactInboxId: string },
) => Promise<void>

export const detectContactAndConversation = async (props: {
  inbox: InboxModel
  incomingContact: IncomingContact
  incomingMessage?: IncomingMessage
  integrationRow: {
    id: string
    auth: AuthValue
    inboxId: string
    [x: string]: unknown
  }
  source: ContactSource
  /** A match the caller already resolved for this identity; skips the lookup. */
  existingContactMatch?: SourceScopedIdentityMatch<ContactInboxWithContact>
  /** Runs inside the creation transaction of a brand-new contact; see `NewContactHook`. */
  onNewContact?: NewContactHook
}): Promise<{
  contactInbox: ContactInboxModel
  contact: ContactModel
  conversation: ConversationModel
  isNewContact: boolean
}> => {
  const {
    incomingContact,
    incomingMessage,
    inbox,
    integrationRow,
    source,
    onNewContact,
  } = props

  const existingContactMatch =
    props.existingContactMatch ??
    (await resolveExistingContactInbox({ inbox, incomingContact }))

  // The conversation source id (e.g. a Facebook post id for comments) keys the
  // conversation; it is null for ordinary DMs. Carried on the conversation row,
  // not the contactInbox (see f0cc49d).
  const conversationSourceId = incomingContact.sourceConversationId ?? null

  // Returning contact: no quota gate (MAC only counts brand-new contacts).
  // `findOrCreate` resolves the existing conversation or opens a fresh one when
  // the source id is new (e.g. a comment on a different post).
  if (existingContactMatch) {
    return await buildExistingContactMatch({
      inbox,
      incomingContact,
      incomingMessage,
      conversationSourceId,
      existing: existingContactMatch.row,
      matchedBy: existingContactMatch.matchedBy,
    })
  }

  // An SMS number is also a phone on an existing contact (imported, or from
  // another channel): attach to it rather than minting a duplicate contact.
  if (inbox.channel === "sms") {
    const attached = await attachSmsToContactByPhone({
      inbox,
      incomingContact,
      incomingMessage,
      conversationSourceId,
      source,
    })
    if (attached) {
      return attached
    }
  }

  try {
    return await createNewContactAndContactInbox({
      inbox,
      integrationRow,
      incomingContact,
      incomingMessage,
      source,
      conversationSourceId,
      onNewContact,
    })
  } catch (error) {
    // D8: two concurrent first-messages from the same identity can both pass
    // the resolver-chain miss above. The loser hits a unique-violation on
    // any `(inboxId, identity)` unique index; its transaction rolls back (no
    // orphan Contact, no MAC double-count). Re-run the resolver chain and
    // return the winning row instead of dead-lettering the job.
    const constraint = getContactInboxIdentityConflictConstraint(error)
    if (!constraint) {
      throw error
    }
    logger.warn(
      { constraint, inboxId: inbox.id, sourceId: incomingContact.sourceId },
      "ContactInbox creation race detected; resolving winning row",
    )
    const winner = await resolveExistingContactInbox({
      inbox,
      incomingContact,
    })
    if (!winner) {
      throw error
    }
    return await buildExistingContactMatch({
      inbox,
      incomingContact,
      incomingMessage,
      conversationSourceId,
      existing: winner.row,
      matchedBy: winner.matchedBy,
    })
  }
}

/**
 * The workspace contact whose phone is the sender's number, in any of the
 * formats it may have been stored in: as sent (E.164), digits only, `+digits`.
 */
const attachSmsToContactByPhone = async (props: {
  inbox: InboxModel
  incomingContact: IncomingContact
  incomingMessage?: IncomingMessage
  conversationSourceId: string | null
  source: ContactSource
}) => {
  const { inbox, incomingContact, incomingMessage, conversationSourceId } =
    props
  const existingContact = await contactService.findByPhoneVariants({
    workspaceId: inbox.workspaceId,
    phoneNumber: incomingContact.sourceId,
  })
  if (!existingContact) {
    return
  }
  const attached = await contactInboxService.createForContact({
    workspaceId: inbox.workspaceId,
    inboxId: inbox.id,
    contactId: existingContact.id,
    channel: inbox.channel as ChannelType,
    sourceId: incomingContact.sourceId,
    source: props.source,
  })
  return await buildExistingContactMatch({
    inbox,
    incomingContact,
    incomingMessage,
    conversationSourceId,
    existing: attached,
    matchedBy: "sourceId",
  })
}

const createNewContactAndContactInbox = async (props: {
  inbox: InboxModel
  integrationRow: {
    id: string
    auth: AuthValue
    inboxId: string
    [x: string]: unknown
  }
  incomingContact: IncomingContact
  incomingMessage?: IncomingMessage
  source: ContactSource
  conversationSourceId: string | null
  onNewContact?: NewContactHook
}): Promise<{
  contactInbox: ContactInboxModel
  contact: ContactModel
  conversation: ConversationModel
  isNewContact: true
}> => {
  const {
    inbox,
    integrationRow,
    incomingContact,
    incomingMessage,
    source,
    conversationSourceId,
    onNewContact,
  } = props

  // `referral` belongs on the ContactInbox, never on the Contact row.
  const {
    referral: _incomingReferral,
    trackingLinkRef: _incomingTrackingLinkRef,
    profileSnapshot: incomingSnapshot,
    ...incomingContactFields
  } = incomingContact
  let contactData: typeof contactModel.$inferInsert = {
    ...incomingContactFields,
    workspaceId: inbox.workspaceId,
  }
  let profileSnapshot: IncomingContact["profileSnapshot"] = incomingSnapshot
  // When the facts were read: the event's own time for a webhook-sourced
  // snapshot, else the start of the profile lookup (set below), so an event that
  // lands while the contact is being created is newer than what it stores.
  let snapshotObservedAt: Date | undefined = incomingSnapshot?.observedAt
    ? new Date(incomingSnapshot.observedAt)
    : undefined
  // The handle only arrives via the on-demand profile lookup (the DM webhook
  // carries none); it belongs on ContactInbox, not on the Contact row.
  let profileSourceUsername: string | undefined
  // Attribution the channel can only read through this profile call (Zalo
  // `dynamic_param`): stored on the ContactInbox, never on the Contact.
  let lookupReferral: MessageReferral | null = null
  let lookupTrackingLinkRef: string | null = null
  let isProfileLookedUp = false
  if (hasOnDemandProfileApi(inbox.channel as ChannelType)) {
    const integrationType =
      inbox.channel === "instagram" && isInstagramViaFacebook(integrationRow)
        ? "instagramFacebook"
        : inbox.channel
    const profileIntegration = allIntegrations[integrationType]
    if (profileIntegration) {
      const profileCtx = await buildContext({
        workspaceId: inbox.workspaceId,
        integrationType,
        integration: integrationRow,
      })
      const lookupStartedAt = new Date()
      try {
        const userProfile = await profileIntegration.runChannelHandler(
          "contact",
          "getProfile",
          {
            ctx: profileCtx,
            data: {
              sourceId: incomingContact.sourceId,
              includeProfileSnapshot: supportsProfileSnapshot(inbox.channel),
              // A lazy-avatar channel creates the contact without its picture:
              // it is fetched the first time the inbox or a system field asks.
              includeAvatar: !isLazyAvatarChannel(inbox.channel),
            },
          },
        )
        const {
          profileSnapshot: resolvedProfileSnapshot,
          referral: resolvedReferral,
          trackingLinkRef: resolvedTrackingLinkRef,
          ...profile
        } = userProfile
        profileSnapshot = resolvedProfileSnapshot
        snapshotObservedAt = lookupStartedAt
        lookupReferral = resolvedReferral ?? null
        lookupTrackingLinkRef = resolvedTrackingLinkRef ?? null
        isProfileLookedUp = true
        // The independent profile lookup can fail while the snapshot (which also
        // carries the handle) succeeds, so fall back to it.
        profileSourceUsername =
          profile.sourceUsername ??
          resolvedProfileSnapshot?.username ??
          undefined
        contactData = {
          ...contactData,
          ...profile,
        }
      } catch (error) {
        logger.warn(
          {
            err: toLogSafeError(error),
            sourceId: incomingContact.sourceId,
            channel: inbox.channel,
          },
          "detectContactAndConversation: getProfile failed, creating contact without profile data",
        )
        // No `contactId` — the contact does not exist yet at this point.
        // `recordProfileRefreshFailure` never throws by contract.
        await recordProfileRefreshFailure({
          channel: inbox.channel,
          workspaceId: inbox.workspaceId,
          // The only identity this row can carry: there is no contact yet.
          sourceId: incomingContact.sourceId,
          error,
        })
      }
    }
  }

  // A channel whose primary identity IS a phone number (a WhatsApp `wa_id`)
  // fills an empty profile phone from it, as the existing-contact path does for
  // a newly learned identity. A scoped id (BSUID) is never a phone (§8.1).
  const phoneNumber =
    contactData.phoneNumber ||
    resolveIdentityPhoneNumber(inbox.channel, incomingContact)

  const finalizedProfile = finalizeContactProfile(
    {
      locale: contactData.locale,
      language: incomingContact.language,
      timezone: contactData.timezone,
    },
    {
      phoneHint: phoneNumber,
      fallbackLocale: inbox.channel === "zalo" ? "vi_VN" : undefined,
    },
  )
  contactData = {
    ...contactData,
    ...(phoneNumber ? { phoneNumber } : {}),
    locale: finalizedProfile.locale,
    timezone: finalizedProfile.timezone,
  }

  const ws = await workspaceService.find({ where: { id: inbox.workspaceId } })
  if (!ws) {
    throw new Error("Workspace not found")
  }

  // New contact. The workspace owner is owner-derived, never request-derived.
  // MAC (monthly active contacts) is the billing gate and a soft cap on
  // resetting plans: admit atomically in Redis, create in a separate
  // transaction, then commit or revoke the slot. Lifetime / period-less owners
  // and `QUOTA_MAC_ADMISSION=lock` keep the distributed-lock gate. The
  // `ContactActiveMonthly` presence row written inside the same
  // transaction makes the `message:received` event emitted later a dedup no-op
  // (no double count). The info-only `contacts` metric is recorded inside
  // `createNewContactWithMac`.
  // Contact + ContactInbox creation share this one transaction (D8): a losing
  // insert's unique-violation rolls back both rows together — no orphan
  // Contact — and is recovered by the caller's try/catch above.
  const result = await quotaEnforcementService.createNewContactWithMac({
    ownerId: ws.ownerId,
    workspaceId: inbox.workspaceId,
    // This job is wrapped in `deferOnLockContention`: losing the lock parks
    // the job instead of failing it, so wait briefly rather than pin a slot.
    lockWaitSeconds: LOCK_CONTENTION_POLICY.lockWaitSeconds,
    create: async (tx) => {
      const newContact = await tx
        .insert(contactModel)
        .values({
          id: createId(),
          ...contactData,
        })
        .returning()
        .then((rows) => rows[0])
      if (!newContact) {
        throw new Error("Contact not found")
      }

      const contactInbox = await tx
        .insert(contactInboxModel)
        .values({
          id: createId(),
          inboxId: inbox.id,
          contactId: newContact.id,
          originalContactId: newContact.id,
          // A click read by the profile lookup makes this an ad contact, like
          // the payload channels (`resolveContactSource` runs before the lookup).
          source: hasGoogleClick(lookupReferral)
            ? contactSources.enum.ads
            : source,
          sourceId: incomingContact.sourceId,
          sourceUserId: incomingContact.sourceUserId ?? null,
          sourceParentUserId: incomingContact.sourceParentUserId ?? null,
          sourceUsername:
            incomingContact.sourceUsername ?? profileSourceUsername ?? null,
          channel: inbox.channel,
          followsBusiness: profileSnapshot?.followsBusiness ?? null,
          followsBusinessObservedAt:
            profileSnapshot?.followsBusiness == null
              ? null
              : (snapshotObservedAt ?? new Date()),
          businessFollowsContact:
            profileSnapshot?.businessFollowsContact ?? null,
          accountVerified: profileSnapshot?.accountVerified ?? null,
          followerCount: profileSnapshot?.followerCount ?? null,
          language: finalizedProfile.language,
        })
        .returning()
        .then((rows) => rows[0])
      if (!contactInbox) {
        throw new Error("Contact inbox not found")
      }

      // A re-created contact keeps its history: cancel any pending message
      // cleanup recorded when a contact with this inbox identity was deleted.
      await messageCleanupService.cancelByInboxSource({
        inboxId: inbox.id,
        sourceIds: [contactInbox.sourceId],
        tx,
      })

      const conversation = await resolveIncomingConversation({
        inbox,
        contactId: newContact.id,
        contactInboxId: contactInbox.id,
        conversationSourceId,
        channelConversationId: incomingContact.channelConversationId,
        incomingMessage,
        tx,
      })

      await onNewContact?.(tx, {
        contactId: newContact.id,
        contactInboxId: contactInbox.id,
      })

      return {
        value: { newContact, contactInbox, conversation },
        contactId: newContact.id,
        contactInboxId: contactInbox.id,
        inboxId: inbox.id,
      }
    },
  })

  if (!result.ok) {
    // The MAC (billing) cap is a deterministic business outcome, not a
    // transient failure: retrying never succeeds. Throw UnrecoverableError so
    // BullMQ fails the job once without retry/backoff instead of dead-lettering
    // the inbound message after exhausting attempts. Logged at `error` (with
    // enough context to identify the dropped contact) so a brand-new
    // contact's first-ever message being silently dropped is discoverable via
    // alerting, not just the account-level MAC banner (which only reflects
    // the aggregate cap, not this specific drop).
    logger.error(
      {
        workspaceId: inbox.workspaceId,
        ownerId: ws.ownerId,
        channel: inbox.channel,
        sourceId: incomingContact.sourceId,
      },
      "Inbound new-contact rejected: MAC limit reached",
    )
    throw new UnrecoverableError("contact_mac_limit_reached")
  }

  const { newContact, contactInbox, conversation } = result.value

  // The click was read by the profile call above (a failed call leaves the
  // session open for the existing-contact lookup).
  if (isProfileLookedUp) {
    await persistNewContactGoogleClick({
      inbox,
      contactInbox,
      referral: lookupReferral,
      trackingLinkRef: lookupTrackingLinkRef,
    })
  }

  if (newContact.avatar) {
    // Inserted directly above (not via contactService), so schedule the
    // background avatar re-encode here.
    await enqueueStoredImageOptimizations([
      {
        kind: "avatar",
        workspaceId: inbox.workspaceId,
        contactId: newContact.id,
        objectKey: newContact.avatar,
      },
    ])
  }

  await emitContactCreated(
    newContact.workspaceId,
    newContact.id,
    newContact.firstName || undefined,
    newContact.phoneNumber || undefined,
    newContact.email || undefined,
    contactInbox.id,
  )

  if (contactInbox.sourceId) {
    emit("analytics:dashboard", {
      eventType: "contact:created",
      workspaceId: newContact.workspaceId,
      contactId: contactInbox.id,
      occurredAt: newContact.createdAt,
      source: contactInbox.source,
      sourceId: contactInbox.sourceId,
      channel: contactInbox.channel,
      inboxId: contactInbox.inboxId,
      language: normalizeLanguage(contactInbox.language) ?? null,
      metadata: {
        triggerContext: {
          triggerSource: "worker",
          triggerHandler: "receiveMessage",
          triggerType: "contact_created",
        },
      },
    })
  }

  return { contactInbox, contact: newContact, conversation, isNewContact: true }
}
