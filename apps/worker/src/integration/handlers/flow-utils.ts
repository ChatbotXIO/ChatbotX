import { logProviderError } from "@chatbotx.io/business/error-log"
import type {
  ContactInboxModel,
  ConversationModel,
  FlowVersionModel,
} from "@chatbotx.io/database/types"
import { webhookChannelOrigin } from "@chatbotx.io/events/context"
import {
  type BaseStepSchema,
  BROADCAST_PAYLOAD_TYPE,
  type ButtonStepProps,
  type EdgeSchema,
  type MetadataPayload,
  type StepType,
} from "@chatbotx.io/flow-config"
import type { CommentAnchor, Variables } from "@chatbotx.io/sdk"
import type { ErrorLogProvider } from "@chatbotx.io/utils/error-log"
import type { SendFrom } from "@chatbotx.io/utils/send-from"
import {
  type BotResponseTrackingContext,
  BROADCAST_SEND_PRIORITY,
  ChatJobAction,
  type ChatJobSendFlowStep,
  chatQueue,
  flowContinuationJobOptions,
  IntegrationJobAction,
  integrationQueue,
  type NodeVisits,
} from "@chatbotx.io/worker-config"
import type { JobsOptions } from "bullmq"
import { waitForChatJobCompletion } from "../utils/message"

export type ExecuteMultipleStepsProps = {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  flowVersion: FlowVersionModel
  useLatestFlowVersion?: boolean
  targetType?: "node" | "button" | "step" | "quickReply"
  targetId?: string
  targetNodeId?: string
  ctx?: {
    variables: Variables
  }
  steps: BaseStepSchema[]
  trackingContext?: BotResponseTrackingContext
  metadata?: MetadataPayload
  isBulkBroadcast?: boolean
  quickReplies?: ButtonStepProps[]
  sendFrom?: SendFrom
  sentByUserId?: string
  nodeVisits?: NodeVisits
  triggerMessageId?: string
  triggerMessageCreatedAt?: Date
  startedByContactMessage?: boolean
  commentAnchor?: CommentAnchor
  appointmentId?: string
  flowExecutionKey?: string
  /**
   * A later step of the node being run is a Get User Data question; message
   * steps pass it on so voice listens for the answer while they are spoken.
   */
  precedesStepQuestion?: boolean
  /** When the job running these steps was due (`jobScheduledAt`); never part of a payload. */
  scheduledAt?: Date
  /** The job is a retry or a stalled-job recovery, not its first run. */
  isRetry?: boolean
}

export type ExecuteStepProps<T> = Omit<ExecuteMultipleStepsProps, "steps"> & {
  step: T
}

export type HeavyStepComputeProps<T> = Pick<
  ExecuteStepProps<T>,
  "conversation" | "contactInbox" | "metadata" | "step"
>

export type HeavyStepProps<T> = ExecuteStepProps<T> & {
  flowExecutionKey: string
}

/**
 * Does this step type produce an outgoing message the contact receives?
 *
 * Exhaustive over `StepType` on purpose: a new step cannot be added without
 * answering this here, or the file stops compiling. The previous hand-written
 * set was defined as "whatever is mapped to `sendFlowMessage`", which silently
 * excluded every step that sends from its own handler — `getUserData` was
 * missing for that reason, so a comment-triggered flow whose question came
 * first never claimed the one comment_id-anchored DM Meta grants per comment,
 * and a question after a `sendText` reached the channel with no anchor, so
 * `assertCommentPrivateReplyFollowUpDeliverable` never ran. Both failed
 * silently. Do not replace this with a derived list again.
 *
 * `true` here means the step may CLAIM the run's `commentAnchor`. Every step
 * receives it (a routing step has to carry it on to the next node), but only
 * these, and the hand-off steps in `ANCHOR_HANDOFF_STEP_TYPES` (`flow.ts`),
 * mark a `private` one spent. A step that sends but cannot carry the
 * anchor must stay `false` — claiming without forwarding burns the comment's
 * single anchored DM on a send that never used it.
 *
 * A separate list, `CHANNEL_DELIVERABLE_STEP_TYPES` (`chat/handlers/
 * send-flow-step.ts`), decides which step payloads that handler can actually
 * hand to a channel. It is not derived from this one and is not exhaustive, so
 * a new step that sends its own payload needs an entry there too.
 */
export const STEP_PRODUCES_MESSAGE: Record<StepType, boolean> = {
  landingPage: false,

  // Channel (H_)
  chooseChannel: false,

  // Send Messages (S_)
  sendText: true,
  sendImage: true,
  sendMultipleImages: true,
  sendCard: true,
  sendCarousel: true,
  sendVideo: true,
  sendGif: true,
  sendMessengerOtn: false,
  sendAudio: true,
  sendFile: true,
  sendQuickReply: true,

  // Wait/Timing (W_)
  waitUserReply: false,
  setDebounce: false,
  wait: false,
  followUp: false,
  getUserData: true,
  typing: false,

  // Contact Operations (C_)
  addContactTag: false,
  removeContactTag: false,
  deleteContact: false,
  blockContact: false,
  addContactNotes: false,
  setCustomField: false,
  clearCustomField: false,
  cancelContactInput: false,
  // Sends a booking prompt from its own handler, but through
  // `sendChatMessage`, whose job type has no `commentAnchor` field — so it
  // cannot forward the anchor yet and must not claim it. Flip to true only
  // together with that plumbing.
  appointmentScheduling: false,
  // Sends its question from its own handler, but through
  // `sendChatMessage`, whose job type has no `commentAnchor` field — so it
  // cannot forward the anchor yet and must not claim it. Flip to true only
  // together with that plumbing.
  questionnaires: false,
  setUpCoupon: false,
  markCouponUsed: false,
  changeGamificationScore: false,
  pipeline: false,
  condition: false,
  evaluateDecision: false,

  // Inbox Operations (I_)
  disableBot: false,
  enableBot: false,
  assignConversation: false,
  autoAssignConversation: false,
  threadControl: false,
  unassignConversation: false,
  markConversationAsUnread: false,
  markConversationAsRead: false,
  followConversation: false,
  unfollowConversation: false,
  archiveConversation: false,
  unarchiveConversation: false,
  notifyAgent: false,

  // AI/OpenAI Operations (A_)
  aiGenerateText: false,
  aiGenerateTextAgent: false,
  aiAnalyzeImage: false,
  aiGenerateImage: false,
  aiEditImage: false,
  aiSegmentImage: false,
  aiSpeechToText: false,
  aiTextToSpeech: false,
  aiExtractData: false,
  aiDeleteMessageHistory: false,

  // Email Operations (E_)
  markEmailVerified: false,
  optInEmail: false,
  optOutEmail: false,

  // Utilities/Tools (U_)
  getDataFromJson: false,
  formatDate: false,
  generateCode: false,
  countCharacters: false,
  performAction: false,
  callApi: false,
  executeJavascript: false,
  splitTraffic: false,
  make: false,
  triggerN8n: false,

  // Flow Operations (F_)
  startAnotherNode: false,
  startExternalFlow: false,
  startExternalNode: false,

  // External/Others (X_)
  openWebsite: false,
  openMiniApp: false,
  callPhoneNumber: true,
  copyText: true,
  addNotes: false,

  // Broadcast Operations (B_)
  subscribeBroadcast: false,
  unsubscribeBroadcast: false,

  // Google Sheets Operations (G_)
  spreadsheetSendData: false,
  spreadsheetGetRow: false,
  spreadsheetGetRandomRow: false,
  spreadsheetUpdateRow: false,
  spreadsheetClearRow: false,

  // Mail Marketing Operations (M_)
  activeCampaignSyncContact: false,
  getResponseAddContact: false,
  mailchimpAddMember: false,
  mailerLiteAddSubscriber: false,
  moosendCreateContact: false,
  dripSubscribeSubscriber: false,
  sendGridAddContact: false,
  klaviyoSyncProfile: false,

  // Sequence Operations (Q_)
  subscribeSequence: false,
  unsubscribeSequence: false,

  // Email
  email: false,

  // WhatsApp Template Message
  sendWaTemplateMessage: true,
  whatsappOptionList: true,
  whatsappCallButton: true,
  sendViewCatalog: true,
  whatsappFlow: true,
  sendProducts: true,
  sendCollection: true,
  sendChannelPost: true,
  whatsappLocation: true,
  sendMessengerTemplateMessage: true,

  // Messenger Operations (N_)
  facebookCustomAudience: false,
  sendMetaCapiEvent: false,
  sendGoogleAdsConversion: false,
  sendTiktokEvent: false,
  setMessengerUserPersistentMenu: false,
  enableMessengerComposer: false,
  disableMessengerComposer: false,
  voiceHangUp: false,
  voiceTransferCall: false,
  setMessengerPersona: false,
  updateMessengerContactData: false,

  // More options — sends a whatsappLocation without the comment anchor.
  findPlacesNearMe: false,

  // Zalo personal: a lookup and a friend request, never a chat message.
  zaloPersonalFindUser: false,
  zaloPersonalFriendRequest: false,
}

/**
 * The `true` half of {@link STEP_PRODUCES_MESSAGE}, as a set — used to decide
 * which step claims a pending `commentAnchor` (comment-triggered private-reply
 * flow) as its first outgoing message.
 */
export const MESSAGE_PRODUCING_STEP_TYPES = new Set<StepType>(
  Object.entries(STEP_PRODUCES_MESSAGE)
    .filter(([, producesMessage]) => producesMessage)
    .map(([stepType]) => stepType as StepType),
)

export type SuccessErrorStepSchema = BaseStepSchema & {
  successNodeId?: string
  errorNodeId?: string
}

/**
 * The node the edge leaving `sourceId` enters. Pass `sourceNodeId` whenever the
 * handle id may not be unique across the flow: condition case ids (and
 * `otherwiseId`) were kept as-is by node Duplicate, so two condition nodes can
 * share a handle id and a handle-only lookup returns the other node's edge.
 */
export const seekConnectedNode = (
  flowVersion: FlowVersionModel,
  sourceId: string,
  sourceNodeId?: string,
) => {
  const connectedNode = (flowVersion.edges as EdgeSchema[]).find(
    (edge) =>
      edge.sourceHandle === sourceId &&
      (sourceNodeId === undefined || edge.source === sourceNodeId),
  )
  return connectedNode?.target
}

/** Id of the flow node whose `details.steps` holds the step `stepId`. */
export const findNodeIdContainingStep = (
  flowVersion: FlowVersionModel,
  stepId: string,
): string | undefined => {
  const nodes = (flowVersion.nodes ?? []) as Array<{
    id: string
    data?: { details?: { steps?: Array<{ id?: string }> } }
  }>
  return nodes.find((node) =>
    node.data?.details?.steps?.some((step) => step.id === stepId),
  )?.id
}

export async function sendFlow(
  props: ExecuteStepProps<SuccessErrorStepSchema>,
  isSuccess: boolean,
) {
  const { conversation, contactInbox, flowVersion, step } = props
  if (!flowVersion) {
    return
  }

  const nodeId: string | undefined = isSuccess
    ? step.successNodeId
    : step.errorNodeId

  if (!nodeId) {
    return
  }

  const connectedNodeId = seekConnectedNode(flowVersion, nodeId)

  if (connectedNodeId) {
    await integrationQueue.add(
      IntegrationJobAction.sendFlow,
      {
        type: IntegrationJobAction.sendFlow,
        data: {
          conversationId: conversation,
          contactInboxId: contactInbox,
          flowId: flowVersion.flowId,
          nodeId: connectedNodeId,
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
}

/**
 * The job options carrying `BROADCAST_SEND_PRIORITY` for a chat job that
 * belongs to a broadcast run, so its sends keep yielding to live traffic.
 * Empty otherwise — a job without a priority runs first. Chat jobs have no
 * continuation tier: the ladder for flow jobs on `integration` is
 * `flowContinuationJobOptions`.
 */
export function broadcastPriorityJobOptions(
  metadata: MetadataPayload | undefined,
): JobsOptions {
  return metadata?.type === BROADCAST_PAYLOAD_TYPE
    ? { priority: BROADCAST_SEND_PRIORITY }
    : {}
}

/**
 * The trailing job-options argument for `queue.add`: `broadcastPriorityJobOptions`
 * when it sets anything, nothing otherwise, so a live job's `add` call keeps
 * its old shape.
 */
function broadcastPriorityOptions(
  metadata: MetadataPayload | undefined,
): [JobsOptions] | [] {
  const options = broadcastPriorityJobOptions(metadata)
  return options.priority === undefined ? [] : [options]
}

/**
 * Enqueue a flow-step chat job and wait for completion to preserve the current
 * node's step ordering while using the analytics-aware flow send path.
 */
export async function enqueueFlowStepMessage(
  data: ChatJobSendFlowStep["data"],
): Promise<void> {
  const job = await chatQueue.add(
    ChatJobAction.sendFlowMessage,
    {
      type: ChatJobAction.sendFlowMessage,
      data,
    },
    ...broadcastPriorityOptions(data.metadata),
  )

  await waitForChatJobCompletion(job, {
    conversationId: data.conversationId,
    stepId: data.step.id,
  })
}

/**
 * Record a third-party failure from inside a flow step's `catch`.
 *
 * Every single-provider step handler attributes a failure identically — the
 * workspace and contact off `conversation`, the contact's channel-side id off
 * `contactInbox`, both already on `ExecuteStepProps` — so the object was
 * hand-copied into a dozen catch blocks, and each new attribution column meant
 * editing all of them with no compiler help for the one that got missed.
 *
 * Takes the props slice rather than the two models so a call site passes the
 * `props` it already holds. `spreadsheet-handler.ts` keeps a thin local wrapper
 * over this because it also pins the provider across its five catch sites.
 */
export const logStepProviderError = (
  provider: ErrorLogProvider,
  props: {
    conversation: Pick<ConversationModel, "workspaceId" | "contactId">
    contactInbox: Pick<ContactInboxModel, "sourceId">
  },
  error: unknown,
  httpCode?: string | null,
): Promise<void> =>
  logProviderError({
    provider,
    workspaceId: props.conversation.workspaceId,
    contactId: props.conversation.contactId,
    sourceId: props.contactInbox.sourceId,
    error,
    httpCode,
  })
