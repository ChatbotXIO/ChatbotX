import { contactCustomFieldValueService } from "@chatbotx.io/business/contact-custom-field-value"
import { smartDelayTypes } from "@chatbotx.io/database/partials"
import type { FlowVersionModel } from "@chatbotx.io/database/types"
import { webhookChannelOrigin } from "@chatbotx.io/events/context"
import {
  type ButtonStepProps,
  computeTriggerAt,
  type EdgeSchema,
  type SplitTrafficStepSchema,
  type StartAnotherNodeStepSchema,
  type StartExternalFlowStepSchema,
  type StartExternalNodeStepSchema,
  type StepType,
  splitWaTemplateStepButtons,
  stepTypes,
  WA_TEMPLATE_STATUS_BRANCHES,
  WA_TEMPLATE_STATUS_BUTTON_LABELS,
  type WaitStepSchema,
  type WaTemplateStatusBranch,
} from "@chatbotx.io/flow-config"
import {
  type ChatJobSendFlowStep,
  flowContinuationJobOptions,
  HeavyJobAction,
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { mintRandomFlowExecutionKey } from "../flow-execution-key"
import { syncActiveCampaignContact } from "./active-campaign-handler"
import { handleAIAnalyzeImage } from "./analyze-image"
import { appointmentScheduling } from "./appointment-scheduling"
import {
  type CallPhoneNumberReplyProps,
  resolveCallPhoneNumberReply,
} from "./call-phone-number"
import { handleCondition } from "./condition"
import {
  addContactNotes,
  addContactSequence,
  addContactTag,
  changeGamificationScore,
  clearContactCustomField,
  deleteContact,
  markEmailVerified,
  optInEmail,
  optInSms,
  optOutEmail,
  optOutSms,
  removeContactSequence,
  removeContactTag,
  setContactCustomField,
  subscribeBroadcast,
  unsubscribeBroadcast,
} from "./contact"
import { type CopyTextReplyProps, resolveCopyTextReply } from "./copy-text"
import { markCouponUsed, setUpCoupon } from "./coupon"
import { handleAIDeleteMessageHistory } from "./delete-message-history"
import { subscribeDripSubscriber } from "./drip-handler"
import { evaluateDecision } from "./evaluate-decision"
import { handleAIExtractData } from "./extract-data/index"
import { handleFacebookCustomAudience } from "./facebook-custom-audience-handler"
import { findPlacesNearMe } from "./find-places-near-me"
import {
  type ExecuteStepProps,
  enqueueFlowStepMessage,
  type HeavyStepProps,
  seekConnectedNode,
} from "./flow-utils"
import { handleFollowUp } from "./follow-up"
import { handleAIGenerateText } from "./generate-text"
import { handleAIGenerateTextAgent } from "./generate-text-agent"
import { addGetResponseContact } from "./get-response-handler"
import { getUserData } from "./get-user-data"
import { handleSendGoogleAdsConversionStep } from "./google-ads/send-google-ads-conversion-step-handler"
import { runViaHeavyWorker } from "./heavy-step-runner"
import { syncKlaviyoProfile } from "./klaviyo-handler"
import { runLeadConnectorStep } from "./lead-connector-handler"
import { addMailchimpMember } from "./mailchimp-handler"
import { addMailerLiteSubscriber } from "./mailer-lite-handler"
import { handleMakeStep } from "./make-handler"
import { updateMessengerContactData } from "./messenger-contact-data"
import {
  disableMessengerComposer,
  enableMessengerComposer,
  setMessengerPersona,
  setMessengerUserPersistentMenu,
} from "./messenger-user-menu"
import { handleSendMetaCapiEventStep } from "./meta-conversions/send-meta-capi-event-step-handler"
import { addOrUpdateMoosendContact } from "./moosend-handler"
import { handlePipelineStep } from "./pipeline"
import { questionnaires } from "./questionnaires"
import { sendEmail } from "./send-email"
import { buildSendFlowJob, pickSendFlowExtras } from "./send-flow-job"
import { addSendGridContact } from "./sendgrid-handler"
import { scheduleSmartDelayResume } from "./smart-delay"
import {
  clearSpreadsheetRow,
  getSpreadsheetRandomRow,
  getSpreadsheetRow,
  sendSpreadsheetData,
  updateSpreadsheetRow,
} from "./spreadsheet-handler"
import {
  stepArchiveConversation,
  stepAssignConversation,
  stepAutoAssignConversation,
  stepBlockContact,
  stepDisableBot,
  stepEnableBot,
  stepFollowConversation,
  stepMarkConversationAsRead,
  stepMarkConversationAsUnread,
  stepSendTyping,
  stepThreadControl,
  stepUnarchiveConversation,
  stepUnassignConversation,
  stepUnfollowConversation,
  stepVoiceHangUp,
  stepVoiceTransferCall,
} from "./step-handlers"
import { handleSendTiktokEventStep } from "./tiktok-events/send-tiktok-event-step-handler"
import {
  countCharacters,
  externalRequest,
  formatDate,
  generateCode,
  getDataFromJSON,
  handleExecuteJavascript,
} from "./tool-handler"
import { handleTriggerN8nStep } from "./trigger-n8n-handler"
import {
  zaloPersonalFindUser,
  zaloPersonalFriendRequest,
} from "./zalo-personal-steps"

/**
 * The delivery statuses of a template step whose button does anything when the
 * status arrives: it runs actions or its handle is wired to another node. A bare
 * placeholder button does nothing, so its status is plain bookkeeping. Matched
 * by label, as the message-status handler matches them.
 */
function connectedStatusBranches(
  step: ChatJobSendFlowStep["data"]["step"],
  flowVersion: FlowVersionModel,
): WaTemplateStatusBranch[] {
  if (step.stepType !== stepTypes.enum.sendWaTemplateMessage) {
    return []
  }
  const { statusButtons } = splitWaTemplateStepButtons(step.buttons)
  const isConnected = (button: ButtonStepProps): boolean =>
    button.steps.length > 0 ||
    seekConnectedNode(flowVersion, button.id) !== undefined
  return WA_TEMPLATE_STATUS_BRANCHES.filter((status) =>
    statusButtons.some(
      (button) =>
        button.label === WA_TEMPLATE_STATUS_BUTTON_LABELS[status] &&
        isConnected(button),
    ),
  )
}

export async function sendFlowMessage(
  props: ExecuteStepProps<ChatJobSendFlowStep["data"]["step"]>,
) {
  const {
    conversation,
    flowVersion,
    useLatestFlowVersion,
    step,
    trackingContext,
    metadata,
    isBulkBroadcast,
    quickReplies,
    sendFrom,
    sentByUserId,
    commentAnchor,
    appointmentId,
    precedesStepQuestion,
  } = props
  const statusBranches = connectedStatusBranches(step, flowVersion)
  await enqueueFlowStepMessage({
    conversationId: conversation.id,
    contactInboxId: props.contactInbox.id,
    flowId: flowVersion.flowId,
    flowVersionId: useLatestFlowVersion ? undefined : flowVersion.id,
    executedFlowVersionId: flowVersion.id,
    step,
    trackingContext,
    metadata,
    isBulkBroadcast,
    quickReplies,
    sendFrom,
    sentByUserId,
    commentAnchor,
    appointmentId,
    ...(statusBranches.length > 0 && { statusBranches }),
    ...(precedesStepQuestion ? { precedesStepQuestion: true } : {}),
    ...(props.smsDirect ? { smsDirect: props.smsDirect } : {}),
  })
}

async function replyWithCallPhoneNumber(props: CallPhoneNumberReplyProps) {
  const step = await resolveCallPhoneNumberReply(props)
  if (step) {
    await sendFlowMessage({ ...props, step, quickReplies: undefined })
  }
}

async function replyWithCopyText(props: CopyTextReplyProps) {
  const step = await resolveCopyTextReply(props)
  if (step) {
    await sendFlowMessage({ ...props, step, quickReplies: undefined })
  }
}

async function splitTraffic({
  conversation,
  contactInbox,
  flowVersion,
  step,
  targetId,
  useLatestFlowVersion,
  metadata,
  isBulkBroadcast,
  sendFrom,
  sentByUserId,
  nodeVisits,
  commentAnchor,
  appointmentId,
  triggerMessageId,
  triggerMessageCreatedAt,
  startedByContactMessage,
}: ExecuteStepProps<SplitTrafficStepSchema>) {
  if (!(targetId && step.cases.length)) {
    return
  }

  const total = step.cases.reduce((sum, c) => sum + c.value, 0)
  const bucket = Math.random() * total
  let cumulative = 0
  let selectedIndex = 0
  for (let i = 0; i < step.cases.length; i++) {
    cumulative += step.cases[i].value
    if (bucket < cumulative) {
      selectedIndex = i
      break
    }
  }

  const sourceHandle = `${targetId}-case-${selectedIndex}`
  const edges = (flowVersion.edges as EdgeSchema[]) ?? []
  const connectedEdge = edges.find((edge) => edge.sourceHandle === sourceHandle)

  if (connectedEdge?.target) {
    await integrationQueue.add(
      IntegrationJobAction.sendFlow,
      {
        type: IntegrationJobAction.sendFlow,
        data: {
          conversationId: conversation.id,
          contactInboxId: contactInbox.id,
          flowId: flowVersion.flowId,
          flowVersionId: useLatestFlowVersion ? undefined : flowVersion.id,
          nodeId: connectedEdge.target,
          // Forward the current job's metadata across the split — without
          // this, a broadcast-dispatched flow crossing a Split Traffic step
          // lost its `broadcastId` attribution and the stop/resume guard in
          // `runFlowNode` never fired for the branch taken here (fix round 1).
          metadata,
          isBulkBroadcast,
          sendFrom,
          sentByUserId,
          nodeVisits,
          triggerMessageId,
          triggerMessageCreatedAt,
          startedByContactMessage,
          commentAnchor,
          appointmentId,
          origin: webhookChannelOrigin(),
        },
      },
      flowContinuationJobOptions(metadata),
    )
  }
}

// Known gap: `commentAnchor` (comment-triggered public/private-reply flows,
// see `flow-utils.ts`) is not threaded into `scheduleSmartDelayResume` —
// `ContactOnSmartDelay` has no column for it, and the resumed `sendFlow` job
// is rebuilt from that DB row alone (`buildSendFlowResumeJob`). A public or
// private reply flow with a "wait" step before its first message step loses
// the anchor: private falls back to the normal (messaging-window-gated) DM
// send, public falls back to a normal flow DM instead of a comment reply.
// Fixing this needs a schema change; out of scope for now.
//
// Accepted residual (fix round 1, stop/resume guard): `metadata` itself DOES
// survive a wait pause — `ContactOnSmartDelay.metadata` is a real column and
// `buildSendFlowResumeJob` (smart-delay.ts) reads it back, so the broadcast
// stop/resume guard in `runFlowNode` still fires correctly on the resumed
// job. What is intentionally NOT carried is `initialBroadcastDispatch`:
// `SmartDelayResumeJobExtras` has no such field, by design — a wait-resume
// is a continuation, not the producer's first dispatch, so replaying it
// would duplicate the flow head. The consequence: a broadcast recipient
// parked on a Wait step whose broadcast gets stopped is skipped without a
// `sent` reset when the wait timer eventually fires (correct — no
// duplicate), but that also means a later broadcast Resume never re-targets
// this recipient (nothing ever reset its row), so its delivery is
// permanently truncated at the wait boundary unless the timer happens to
// fire while the broadcast is independently sendable again. Do not "fix" this
// by threading `initialBroadcastDispatch` through the resume path — that
// would reintroduce the same duplicate-delivery bug this guard exists to
// prevent.
//
async function handleWait({
  conversation,
  flowVersion,
  contactInbox,
  targetId,
  step,
  useLatestFlowVersion,
  metadata,
  sendFrom,
  appointmentId,
}: ExecuteStepProps<WaitStepSchema>): Promise<ExecuteStepResult> {
  if (!(targetId && step)) {
    return { status: "skip", result: null }
  }

  if (!contactInbox) {
    return { status: "skip", result: null }
  }

  const contactInboxId = contactInbox.id

  const triggerAt = await computeTriggerAt(step, async (customFieldId) => {
    try {
      return await contactCustomFieldValueService.findValue({
        contactId: contactInbox.contactId,
        customFieldId,
      })
    } catch (err) {
      logger.error(
        { err, customFieldId },
        "Failed to query custom field for wait step",
      )
      return null
    }
  })

  if (!triggerAt) {
    return {
      status: "error",
      errorMessage: "Unable to compute wait triggerAt",
      result: null,
    }
  }

  const connectedNodeId = seekConnectedNode(flowVersion, targetId)

  if (!connectedNodeId) {
    return { status: "skip", result: null }
  }

  await scheduleSmartDelayResume({
    type: smartDelayTypes.enum.waitNode,
    triggerAt,
    workspaceId: conversation.workspaceId,
    flowId: flowVersion.flowId,
    flowVersionId: useLatestFlowVersion ? null : flowVersion.id,
    conversationId: conversation.id,
    contactInboxId,
    nodeId: connectedNodeId,
    stepId: step.id,
    metadata,
    sendFrom,
    appointmentId,
  })

  return { status: "wait", result: null }
}

async function startAnotherNode(
  props: ExecuteStepProps<StartAnotherNodeStepSchema>,
) {
  await integrationQueue.add(
    IntegrationJobAction.sendFlow,
    {
      type: IntegrationJobAction.sendFlow,
      data: {
        conversationId: props.conversation.id,
        contactInboxId: props.contactInbox.id,
        flowId: props.flowVersion.flowId,
        flowVersionId: props.flowVersion.id,
        nodeId: props.step.nodeId,
        metadata: props.metadata,
        isBulkBroadcast: props.isBulkBroadcast,
        appointmentId: props.appointmentId,
        sendFrom: props.sendFrom,
        sentByUserId: props.sentByUserId,
        nodeVisits: props.nodeVisits,
        triggerMessageId: props.triggerMessageId,
        triggerMessageCreatedAt: props.triggerMessageCreatedAt,
        startedByContactMessage: props.startedByContactMessage,
        commentAnchor: props.commentAnchor,
        origin: webhookChannelOrigin(),
      },
    },
    flowContinuationJobOptions(props.metadata),
  )
}

async function startExternalFlow(
  props: ExecuteStepProps<StartExternalFlowStepSchema>,
) {
  await integrationQueue.add(
    IntegrationJobAction.sendFlow,
    buildSendFlowJob(
      {
        conversationId: props.conversation.id,
        contactInboxId: props.contactInbox.id,
        flowId: props.step.flowId,
      },
      pickSendFlowExtras(props),
    ),
    flowContinuationJobOptions(props.metadata),
  )
}

async function startExternalNode(
  props: ExecuteStepProps<StartExternalNodeStepSchema>,
) {
  await integrationQueue.add(
    IntegrationJobAction.sendFlow,
    buildSendFlowJob(
      {
        conversationId: props.conversation.id,
        contactInboxId: props.contactInbox.id,
        flowId: props.step.flowId,
        nodeId: props.step.nodeId,
      },
      pickSendFlowExtras(props),
    ),
    flowContinuationJobOptions(props.metadata),
  )
}

/** Triggers `step.states` routing to a connected node */
export type StepRoutingStatus = "success" | "error" | "skip"

/**
 * Stops the step execution loop without routing to another node.
 * - `wait`: resume at a scheduled future time via smart delay
 * - `retry`: resume when the user sends their next message (getUserData challenge)
 */
export type StepControlStatus = "wait" | "retry"

export type ExecuteStepStatus = StepRoutingStatus | StepControlStatus

export type ExecuteStepResult = {
  status: ExecuteStepStatus
  errorMessage?: string
  result: unknown
  /** Hold the flow this long before the next step or node runs. */
  delayNextMs?: number
}

function toHeavyStepProps<T extends { id: string }>(
  props: ExecuteStepProps<T>,
): HeavyStepProps<T> {
  if (props.flowExecutionKey) {
    return { ...props, flowExecutionKey: props.flowExecutionKey }
  }

  const flowExecutionKey = mintRandomFlowExecutionKey("flow-inline-")
  logger.warn(
    {
      flowExecutionKey,
      conversationId: props.conversation.id,
      contactInboxId: props.contactInbox.id,
      stepId: props.step.id,
    },
    "Flow step is missing flowExecutionKey; generated fallback key",
  )

  return { ...props, flowExecutionKey }
}

export const flowStepHandlers: Record<
  StepType,
  | ((
      // biome-ignore lint/suspicious/noExplicitAny: safe to use any
      props: ExecuteStepProps<any>,
    ) => Promise<ExecuteStepResult> | Promise<void>)
  | undefined
> = {
  [stepTypes.enum.addContactNotes]: addContactNotes,
  [stepTypes.enum.addContactTag]: addContactTag,
  [stepTypes.enum.archiveConversation]: stepArchiveConversation,
  [stepTypes.enum.assignConversation]: stepAssignConversation,
  [stepTypes.enum.autoAssignConversation]: stepAutoAssignConversation,
  [stepTypes.enum.threadControl]: stepThreadControl,
  [stepTypes.enum.blockContact]: stepBlockContact,
  [stepTypes.enum.callApi]: externalRequest,
  [stepTypes.enum.make]: handleMakeStep,
  [stepTypes.enum.triggerN8n]: handleTriggerN8nStep,
  [stepTypes.enum.executeJavascript]: handleExecuteJavascript,
  [stepTypes.enum.cancelContactInput]: undefined,
  [stepTypes.enum.clearCustomField]: clearContactCustomField,
  [stepTypes.enum.countCharacters]: countCharacters,
  [stepTypes.enum.deleteContact]: deleteContact,
  [stepTypes.enum.disableBot]: stepDisableBot,
  [stepTypes.enum.enableBot]: stepEnableBot,
  [stepTypes.enum.followConversation]: stepFollowConversation,
  [stepTypes.enum.formatDate]: formatDate,
  [stepTypes.enum.generateCode]: generateCode,
  [stepTypes.enum.getDataFromJson]: getDataFromJSON,
  [stepTypes.enum.landingPage]: undefined,
  [stepTypes.enum.markEmailVerified]: markEmailVerified,
  [stepTypes.enum.activeCampaignSyncContact]: syncActiveCampaignContact,
  [stepTypes.enum.facebookCustomAudience]: handleFacebookCustomAudience,
  [stepTypes.enum.sendMetaCapiEvent]: handleSendMetaCapiEventStep,
  [stepTypes.enum.sendGoogleAdsConversion]: handleSendGoogleAdsConversionStep,
  [stepTypes.enum.sendTiktokEvent]: handleSendTiktokEventStep,
  [stepTypes.enum.getResponseAddContact]: addGetResponseContact,
  [stepTypes.enum.dripSubscribeSubscriber]: subscribeDripSubscriber,
  [stepTypes.enum.mailchimpAddMember]: addMailchimpMember,
  [stepTypes.enum.mailerLiteAddSubscriber]: addMailerLiteSubscriber,
  [stepTypes.enum.klaviyoSyncProfile]: syncKlaviyoProfile,
  [stepTypes.enum.moosendCreateContact]: addOrUpdateMoosendContact,
  [stepTypes.enum.sendGridAddContact]: addSendGridContact,
  [stepTypes.enum.notifyAgent]: undefined,
  [stepTypes.enum.openWebsite]: undefined,
  [stepTypes.enum.openMiniApp]: undefined,
  [stepTypes.enum.callPhoneNumber]: replyWithCallPhoneNumber,
  [stepTypes.enum.copyText]: replyWithCopyText,
  [stepTypes.enum.aiAnalyzeImage]: handleAIAnalyzeImage,
  [stepTypes.enum.aiDeleteMessageHistory]: handleAIDeleteMessageHistory,
  [stepTypes.enum.aiEditImage]: (props) =>
    runViaHeavyWorker(HeavyJobAction.aiEditImage, toHeavyStepProps(props)),
  [stepTypes.enum.aiGenerateImage]: (props) =>
    runViaHeavyWorker(HeavyJobAction.aiGenerateImage, toHeavyStepProps(props)),
  [stepTypes.enum.aiSegmentImage]: (props) =>
    runViaHeavyWorker(HeavyJobAction.aiSegmentImage, toHeavyStepProps(props)),
  [stepTypes.enum.aiGenerateTextAgent]: handleAIGenerateTextAgent,
  [stepTypes.enum.aiGenerateText]: handleAIGenerateText,
  [stepTypes.enum.aiExtractData]: handleAIExtractData,
  [stepTypes.enum.aiSpeechToText]: (props) =>
    runViaHeavyWorker(HeavyJobAction.aiSpeechToText, toHeavyStepProps(props)),
  [stepTypes.enum.aiTextToSpeech]: (props) =>
    runViaHeavyWorker(HeavyJobAction.aiTextToSpeech, toHeavyStepProps(props)),
  [stepTypes.enum.optInEmail]: optInEmail,
  [stepTypes.enum.optOutEmail]: optOutEmail,
  [stepTypes.enum.optInSms]: optInSms,
  [stepTypes.enum.optOutSms]: optOutSms,
  [stepTypes.enum.performAction]: undefined,
  [stepTypes.enum.removeContactTag]: removeContactTag,
  [stepTypes.enum.sendAudio]: sendFlowMessage,
  [stepTypes.enum.sendCard]: sendFlowMessage,
  [stepTypes.enum.sendCarousel]: sendFlowMessage,
  [stepTypes.enum.sendFile]: sendFlowMessage,
  [stepTypes.enum.sendGif]: sendFlowMessage,
  [stepTypes.enum.sendImage]: sendFlowMessage,
  [stepTypes.enum.sendMessengerOtn]: undefined,
  [stepTypes.enum.sendMultipleImages]: sendFlowMessage,
  [stepTypes.enum.sendText]: sendFlowMessage,
  [stepTypes.enum.sendVideo]: sendFlowMessage,
  [stepTypes.enum.setCustomField]: setContactCustomField,
  [stepTypes.enum.setDebounce]: undefined,
  [stepTypes.enum.unarchiveConversation]: stepUnarchiveConversation,
  [stepTypes.enum.unassignConversation]: stepUnassignConversation,
  [stepTypes.enum.markConversationAsUnread]: stepMarkConversationAsUnread,
  [stepTypes.enum.markConversationAsRead]: stepMarkConversationAsRead,
  [stepTypes.enum.unfollowConversation]: stepUnfollowConversation,
  [stepTypes.enum.getUserData]: getUserData,
  [stepTypes.enum.wait]: handleWait,
  [stepTypes.enum.followUp]: handleFollowUp,
  [stepTypes.enum.startExternalFlow]: startExternalFlow,
  [stepTypes.enum.chooseChannel]: undefined,
  [stepTypes.enum.appointmentScheduling]: appointmentScheduling,
  [stepTypes.enum.questionnaires]: questionnaires,
  [stepTypes.enum.setUpCoupon]: setUpCoupon,
  [stepTypes.enum.markCouponUsed]: markCouponUsed,
  [stepTypes.enum.condition]: handleCondition,
  [stepTypes.enum.evaluateDecision]: evaluateDecision,
  [stepTypes.enum.subscribeBroadcast]: subscribeBroadcast,
  [stepTypes.enum.unsubscribeBroadcast]: unsubscribeBroadcast,
  [stepTypes.enum.splitTraffic]: splitTraffic,
  [stepTypes.enum.startAnotherNode]: startAnotherNode,
  [stepTypes.enum.startExternalNode]: startExternalNode,
  [stepTypes.enum.addNotes]: undefined,
  [stepTypes.enum.spreadsheetGetRow]: getSpreadsheetRow,
  [stepTypes.enum.spreadsheetClearRow]: clearSpreadsheetRow,
  [stepTypes.enum.spreadsheetGetRandomRow]: getSpreadsheetRandomRow,
  [stepTypes.enum.spreadsheetSendData]: sendSpreadsheetData,
  [stepTypes.enum.spreadsheetUpdateRow]: updateSpreadsheetRow,
  [stepTypes.enum.waitUserReply]: undefined,
  [stepTypes.enum.subscribeSequence]: addContactSequence,
  [stepTypes.enum.changeGamificationScore]: changeGamificationScore,
  [stepTypes.enum.pipeline]: handlePipelineStep,
  [stepTypes.enum.unsubscribeSequence]: removeContactSequence,
  [stepTypes.enum.sendQuickReply]: sendFlowMessage,
  [stepTypes.enum.email]: sendEmail,
  [stepTypes.enum.typing]: stepSendTyping,
  [stepTypes.enum.sendWaTemplateMessage]: sendFlowMessage,
  [stepTypes.enum.sendMessengerTemplateMessage]: sendFlowMessage,
  [stepTypes.enum.whatsappOptionList]: sendFlowMessage,
  [stepTypes.enum.whatsappCallButton]: sendFlowMessage,
  [stepTypes.enum.sendViewCatalog]: sendFlowMessage,
  [stepTypes.enum.whatsappFlow]: sendFlowMessage,
  [stepTypes.enum.sendProducts]: sendFlowMessage,
  [stepTypes.enum.sendCollection]: sendFlowMessage,
  [stepTypes.enum.sendChannelPost]: sendFlowMessage,
  [stepTypes.enum.whatsappLocation]: sendFlowMessage,
  [stepTypes.enum.setMessengerUserPersistentMenu]:
    setMessengerUserPersistentMenu,
  [stepTypes.enum.enableMessengerComposer]: enableMessengerComposer,
  [stepTypes.enum.disableMessengerComposer]: disableMessengerComposer,
  [stepTypes.enum.voiceHangUp]: stepVoiceHangUp,
  [stepTypes.enum.voiceTransferCall]: stepVoiceTransferCall,
  [stepTypes.enum.setMessengerPersona]: setMessengerPersona,
  [stepTypes.enum.updateMessengerContactData]: updateMessengerContactData,
  [stepTypes.enum.findPlacesNearMe]: (props) =>
    findPlacesNearMe(props, sendFlowMessage),
  [stepTypes.enum.zaloPersonalFindUser]: zaloPersonalFindUser,
  [stepTypes.enum.zaloPersonalFriendRequest]: zaloPersonalFriendRequest,
  [stepTypes.enum.leadConnector]: runLeadConnectorStep,
}
