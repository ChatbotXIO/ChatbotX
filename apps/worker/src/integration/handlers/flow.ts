import { createHash } from "node:crypto"
import { automatedResponseService } from "@chatbotx.io/automated-response"
import {
  broadcastService,
  contactActivityService,
  resolveSmsDeliveryTarget,
} from "@chatbotx.io/business"
import { and, db, eq } from "@chatbotx.io/database/client"
import { channelTypes } from "@chatbotx.io/database/partials"
import { createMessageRepository } from "@chatbotx.io/database/repositories"
import { contactsOnBroadcastsModel } from "@chatbotx.io/database/schema"
import type {
  ContactInboxModel,
  ConversationModel,
  FlowVersionModel,
} from "@chatbotx.io/database/types"
import { emit } from "@chatbotx.io/event-bus"
import { webhookChannelOrigin } from "@chatbotx.io/events/context"
import {
  type BaseStepSchema,
  BROADCAST_PAYLOAD_TYPE,
  type ButtonStepProps,
  decodeButtonPayload,
  type EdgeSchema,
  type FlowActionTargetType,
  type FlowNode,
  findWhatsappFlowStepByButtonId,
  flowActionTargetTypes,
  flowEventTypeSchema,
  isQuickReplyCarrierStep,
  type MetadataPayload,
  resolveFlowActionTarget,
  type StepType,
  stepTypes,
} from "@chatbotx.io/flow-config"
import { logDiagnostic } from "@chatbotx.io/logger"
import {
  type CommentAnchor,
  initVariables,
  SdkException,
  type Variables,
} from "@chatbotx.io/sdk"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import type { SendFrom } from "@chatbotx.io/utils/send-from"
import {
  type BotResponseTrackingContext,
  flowContinuationJobOptions,
  IntegrationJobAction,
  type IntegrationJobRunFlowNode,
  type IntegrationJobSendFlowPostback,
  type IntegrationJobSendFlowQuickReply,
  integrationQueue,
  type NodeVisits,
  type SmsDirectDelivery,
} from "@chatbotx.io/worker-config"
import {
  detectConversationAndContactInbox,
  detectFlowVersion,
} from "../../lib/db"
import { logger } from "../../lib/logger"
import {
  isDurableFlowExecutionKey,
  mintRandomFlowExecutionKey,
} from "../flow-execution-key"
import {
  type ContinuationChain,
  createContinuationChain,
  type DeferredBranchJob,
  type SendFlowJobData,
} from "./flow-continuation"
import {
  type ExecuteMultipleStepsProps,
  MESSAGE_PRODUCING_STEP_TYPES,
  seekConnectedNode,
} from "./flow-utils"
import {
  handlePollTap,
  POLL_FLOW_CONTEXT_ID,
  POLL_RICH_RESPONSE_LOOKBACK_MS,
} from "./poll"
import {
  armQuickReplySettings,
  clearQuickReplyChallengeOnTap,
  clearQuickReplyPendingOnFlowEntry,
  clearVoiceStepChallengeOnTap,
} from "./quick-reply-settings"
import { executeRichActions } from "./rich-response/action-executor"
import { richButtonPayloadSchema } from "./rich-response/button-payload"
import {
  type ExecuteStepResult,
  flowStepHandlers,
  type StepRoutingStatus,
} from "./step"
import { applyWhatsappFlowResponseSideEffects } from "./whatsapp-flow-response"

const ROUTING_STATUSES = new Set<StepRoutingStatus>([
  "success",
  "error",
  "skip",
])

/**
 * A state branch is enqueued after its parent step finishes. Reusing this id
 * on a parent-job retry prevents the same completed decision/action from
 * starting the target node twice. Node visits are part of the identity so a
 * deliberate loop can still revisit the same state in a later iteration.
 */
function getStateContinuationJobId(input: {
  flowExecutionKey: string | undefined
  nodeVisits: NodeVisits | undefined
  sourceStepId: string
  stateId: string
  targetNodeId: string
}): string | undefined {
  if (!isDurableFlowExecutionKey(input.flowExecutionKey)) {
    return
  }

  const identity = JSON.stringify({
    flowExecutionKey: input.flowExecutionKey,
    nodeVisits: input.nodeVisits,
    sourceStepId: input.sourceStepId,
    stateId: input.stateId,
    targetNodeId: input.targetNodeId,
  })
  return `flow-state-${createHash("sha256").update(identity).digest("hex")}`
}

function findQuickReplyCarrierStep(props: {
  channel: string | null | undefined
  steps: BaseStepSchema[]
}) {
  for (let index = props.steps.length - 1; index >= 0; index--) {
    const step = props.steps[index]
    if (step && isQuickReplyCarrierStep(props.channel, step)) {
      return step
    }
  }
}

/**
 * Max times a single node may execute within one uninterrupted run.
 * The counter rides sendFlow jobs and resets on user pauses.
 */
export const MAX_NODE_EXECUTIONS = 3

export type {
  ExecuteMultipleStepsProps,
  ExecuteStepProps,
  SuccessErrorStepSchema,
} from "./flow-utils"
export { seekConnectedNode, sendFlow } from "./flow-utils"

/**
 * Steps whose Success/Skip branch runs and then the flow also continues past
 * the step. Get User Data works this way so a flow can react to the answer
 * (or the skip) and still carry on, like the Continue output after it.
 */
const CONTINUES_AFTER_BRANCH_STEP_TYPES: ReadonlySet<StepType> =
  new Set<StepType>([stepTypes.enum.getUserData])

/**
 * Steps whose handler dispatches another run itself (a matched case, a split
 * bucket, a node jump, another flow) and forward the run's `commentAnchor` to
 * it. A Start Another Flow / Node step also lets this run carry on through its
 * Continue output, so an unspent `private` anchor would be owned by two runs and
 * both would call Meta's comment_id private reply, which accepts one per comment.
 * The dispatched run owns it; the rest of this run continues with it spent.
 */
const ANCHOR_HANDOFF_STEP_TYPES: ReadonlySet<StepType> = new Set<StepType>([
  stepTypes.enum.condition,
  stepTypes.enum.splitTraffic,
  stepTypes.enum.startAnotherNode,
  stepTypes.enum.startExternalFlow,
  stepTypes.enum.startExternalNode,
])

type ExecuteStepsAndQuickRepliesProps = {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  flowVersion: FlowVersionModel
  useLatestFlowVersion: boolean
  details: {
    beforeStep?: BaseStepSchema | null
    steps?: BaseStepSchema[] | null
    quickReplies?: ButtonStepProps[] | null
  }
  startFromStepId?: string
  targetType: "node" | "button" | "step" | "quickReply"
  targetId: string
  targetNodeId?: string
  triggerNextNode?: boolean
  ctx: {
    variables: Variables
  }
  trackingContext?: BotResponseTrackingContext
  metadata?: MetadataPayload
  isBulkBroadcast?: boolean
  sendFrom?: SendFrom
  sentByUserId?: string
  nodeVisits?: NodeVisits
  triggerMessageId?: string
  triggerMessageCreatedAt?: Date
  startedByContactMessage?: boolean
  commentAnchor?: CommentAnchor
  appointmentId?: string
  flowExecutionKey?: string
  /** When the job running this node was due (`jobScheduledAt`); not part of any payload. */
  scheduledAt?: Date
  /** See `IntegrationJobRunFlowNode["data"]["thenSendFlow"]`. */
  thenSendFlow?: SendFlowJobData
  /** See `IntegrationJobRunFlowNode["data"]["branchedNodeId"]`. */
  branchedNodeId?: string
}

type ExecuteMultipleStepsOptions = {
  /** Return the branch of a CONTINUES_AFTER_BRANCH step instead of enqueuing it. */
  shouldDeferContinuingBranch?: boolean
  /** Rides on a branch that ends the node's run (see `thenSendFlow`). */
  thenSendFlow?: SendFlowJobData
}

/**
 * A run whose target was removed from the flow (edited since the job was
 * queued) can never succeed, but the continuation it carries still can: run it
 * instead of failing, so the flow past the branch is not lost with it.
 */
async function releaseContinuationOfMissingTarget(
  props: SendFlowJobData,
): Promise<boolean> {
  if (!props.thenSendFlow) {
    return false
  }
  logger.warn(
    { flowId: props.flowId, nodeId: props.nodeId, targetId: props.targetId },
    "sendFlow target no longer exists in the flow; running its pending continuation",
  )
  await integrationQueue.add(
    IntegrationJobAction.sendFlow,
    { type: IntegrationJobAction.sendFlow, data: props.thenSendFlow },
    flowContinuationJobOptions(props.thenSendFlow.metadata),
  )
  return true
}

/** A job carries either an entity ID or the already-loaded entity. */
type FlowJobEntityRef =
  | string
  | Pick<ConversationModel | ContactInboxModel, "id">

const getFlowJobEntityId = (value: FlowJobEntityRef): string =>
  typeof value === "string" ? value : value.id

type FlowExecutionOptions = {
  flowExecutionKey?: string
  scheduledAt?: Date
}

function resolveFlowExecutionKey(
  options: FlowExecutionOptions | undefined,
  context: Record<string, unknown>,
): string {
  if (options?.flowExecutionKey) {
    return options.flowExecutionKey
  }

  const flowExecutionKey = mintRandomFlowExecutionKey("flow-inline-")
  logger.warn(
    { ...context, flowExecutionKey },
    "Flow execution is missing parent job id; generated fallback key",
  )
  return flowExecutionKey
}

const createFlowActionWarningContext = (data: {
  conversationId: FlowJobEntityRef
  contactInboxId: FlowJobEntityRef
  action: string
}) => ({
  conversationId: getFlowJobEntityId(data.conversationId),
  contactInboxId: getFlowJobEntityId(data.contactInboxId),
  action: data.action,
})

/** A review thread takes public replies only: a flow would answer the reviewer by DM. */
const isReviewConversationRefused = (
  conversation: Pick<ConversationModel, "id" | "sourceId">,
  handler: string,
): boolean => {
  if (conversationKindOfSource(conversation.sourceId) !== "review") {
    return false
  }
  logger.warn({ conversationId: conversation.id, handler }, "reviewFlowRefused")
  return true
}

export const runFlowNode = async (
  props: IntegrationJobRunFlowNode["data"],
  options?: FlowExecutionOptions,
) => {
  if (!props.flowId) {
    logger.debug({ props }, "runFlowNode is called without flowId")
    return
  }

  // Stop/resume guard: a broadcast-dispatched flow job already in the queue
  // when the broadcast was stopped (or resumed under a new epoch) must not
  // continue running the flow.
  //
  // Accepted attribution-loss boundary — WEBVIEW re-entry: the webview
  // submission actions (apps/builder/src/app/{booking,extensions}/**/actions)
  // resume a flow mid-node but build a brand-new `metadata` payload of their
  // own type (the webview token has no slot for broadcast metadata), so this
  // guard's type check never matches and the flow remainder runs unguarded
  // after that user-driven action. Never a duplicate (no marker → no reset).
  // Flow-internal re-dispatches (next-node hops, button/quick-reply chains,
  // split traffic) DO propagate `metadata`, so they stay guarded. Closing the
  // webview gap would require threading broadcast metadata through the
  // webview token schema — future round.
  if (props.metadata?.type === BROADCAST_PAYLOAD_TYPE) {
    const broadcastMeta = props.metadata
    const sendable = await broadcastService.findSendableBroadcast(
      broadcastMeta.broadcastId,
    )

    if (!sendable) {
      // Reset only on the producer's own first dispatch. `initialBroadcastDispatch`
      // is an EXPLICIT marker (see its doc comment in worker-config) — never
      // inferred from job-data field absence. Every re-dispatch (splitTraffic,
      // startAnotherNode, startExternalFlow/Node, condition routing,
      // per-step continuation, smart-delay/wait resume, …) leaves it unset,
      // so a missing marker always fails toward skip-without-reset
      // (under-delivery, never a duplicate send) instead of replaying the
      // flow head on Resume.
      const contactKey = {
        contactInboxId: getFlowJobEntityId(props.contactInboxId),
      }
      const isResumedSince =
        props.initialBroadcastDispatch === true &&
        (await broadcastService.resolveSendAfterBroadcastStop({
          broadcastId: broadcastMeta.broadcastId,
          contactKey,
        }))

      if (!isResumedSince) {
        logger.debug(
          {
            broadcastId: broadcastMeta.broadcastId,
            initialBroadcastDispatch: props.initialBroadcastDispatch === true,
          },
          "runFlowNode: broadcast no longer sendable, skipping",
        )
        return
      }
    }
  }

  const { trackingContext, metadata, sendFrom, commentAnchor } = props
  const flowExecutionKey = resolveFlowExecutionKey(options, {
    conversationId: getFlowJobEntityId(props.conversationId),
    contactInboxId: getFlowJobEntityId(props.contactInboxId),
    flowId: props.flowId,
  })
  const { conversation, contactInbox } =
    await detectConversationAndContactInbox({
      conversationId: props.conversationId,
      contactInboxId: props.contactInboxId,
    })
  if (isReviewConversationRefused(conversation, "runFlowNode")) {
    return
  }
  const { flowVersion, useLatestFlowVersion } = await detectFlowVersion({
    flowId: props.flowId,
    flowVersionId: props.flowVersionId,
    workspaceId: conversation.workspaceId,
  })

  const nodes = flowVersion.nodes as unknown as FlowNode[]

  // A re-dispatched job continuing a button/quickReply's own multi-step chain
  // (executeMultipleStepsGenerator's one-step-per-job loop) carries its target
  // explicitly. Resolving by nodeId alone would land on the containing node's
  // details instead of the button/quickReply's, and startFromStepId would
  // never match one of the node's own step ids.
  let details: ExecuteStepsAndQuickRepliesProps["details"]
  let targetType: ExecuteStepsAndQuickRepliesProps["targetType"]
  let targetId: string
  let targetNodeId: string

  if (
    props.targetType === flowActionTargetTypes.button ||
    props.targetType === flowActionTargetTypes.quickReply
  ) {
    const resolved = props.targetId
      ? resolveFlowActionTarget(nodes, props.targetId)
      : null
    if (!resolved) {
      if (await releaseContinuationOfMissingTarget(props)) {
        return
      }
      throw new SdkException(
        "FlowVersion does not contain the button/quickReply target",
      )
    }
    details = resolved.details
    targetType = resolved.targetType
    targetId = resolved.details.id
    targetNodeId = resolved.nodeId ?? props.nodeId ?? ""
  } else {
    // Process to find start node. Try to find by nodeId first, if not found, try to find by isStartNode.
    const targetNode = props.nodeId
      ? nodes.find((n) => n.id === props.nodeId)
      : nodes.find((n) => n.data.isStartNode)
    if (!targetNode) {
      if (await releaseContinuationOfMissingTarget(props)) {
        return
      }
      throw new SdkException("FlowVersion does not contain start node")
    }
    details = targetNode.data.details
    targetType = "node"
    targetId = targetNode.id
    targetNodeId = targetNode.id
  }

  try {
    await runStepsAndQuickReplies({
      conversation,
      contactInbox,
      flowVersion,
      useLatestFlowVersion,
      details,
      targetType,
      targetId,
      targetNodeId,
      startFromStepId: props.startFromStepId,
      ctx: {
        variables: initVariables(),
      },
      trackingContext,
      metadata,
      isBulkBroadcast:
        props.isBulkBroadcast ?? props.initialBroadcastDispatch === true,
      sendFrom,
      startedByContactMessage: props.startedByContactMessage,
      nodeVisits: props.nodeVisits,
      commentAnchor,
      appointmentId: props.appointmentId,
      sentByUserId: props.sentByUserId,
      flowExecutionKey,
      scheduledAt: options?.scheduledAt,
      thenSendFlow: props.thenSendFlow,
      branchedNodeId: props.branchedNodeId,
    })
  } catch (error) {
    if (props.metadata?.type === BROADCAST_PAYLOAD_TYPE) {
      const broadcastMeta = props.metadata
      await db
        .update(contactsOnBroadcastsModel)
        .set({ failedAt: new Date() })
        .where(
          and(
            eq(
              contactsOnBroadcastsModel.broadcastId,
              broadcastMeta.broadcastId,
            ),
            eq(contactsOnBroadcastsModel.contactId, conversation.contactId),
          ),
        )
        .catch((dbErr) =>
          logger.error(
            { err: dbErr },
            "Failed to mark broadcast contact as failed",
          ),
        )
    }
    throw error
  }
}

export async function runStepsAndQuickReplies(
  props: ExecuteStepsAndQuickRepliesProps,
) {
  const chain = createContinuationChain(props.thenSendFlow)
  const result = await runNodeSteps(props, chain)
  await chain.finish()
  return result
}

/**
 * How a node's step is delivered. A node authored for SMS (`chooseChannel` =
 * `sms`) texts the contact even when the run is on another channel (a
 * Messenger flow); every other node uses the run's own contact inbox.
 *
 * - The contact has its own SMS contact inbox: the step runs on it, like any
 *   SMS conversation.
 * - Otherwise the step stays on the run's contact inbox and carries
 *   `smsDirect`: the text goes to the contact's phone number from the
 *   workspace SMS number, and no SMS contact inbox is created. Replies to such
 *   a text do not reach this run, so only Send Text is delivered this way.
 *
 * `null` means the step is skipped (no phone, no connected SMS number, or a
 * step that cannot go direct); it is never sent on the run's channel. Only
 * message steps move: actions and the node's continuation stay on the run's
 * contact inbox.
 */
async function resolveStepDelivery(
  props: ExecuteStepsAndQuickRepliesProps,
  step: BaseStepSchema,
): Promise<{
  contactInbox: ContactInboxModel
  smsDirect?: SmsDirectDelivery
} | null> {
  const beforeStep = props.details.beforeStep
  const nodeChannel =
    beforeStep?.stepType === stepTypes.enum.chooseChannel &&
    "channel" in beforeStep
      ? beforeStep.channel
      : undefined
  if (
    nodeChannel !== channelTypes.enum.sms ||
    props.contactInbox.channel === channelTypes.enum.sms ||
    !MESSAGE_PRODUCING_STEP_TYPES.has(step.stepType)
  ) {
    return { contactInbox: props.contactInbox }
  }
  const logContext = {
    conversationId: props.conversation.id,
    flowId: props.flowVersion.flowId,
    nodeId: props.targetNodeId,
    stepId: step.id,
    stepType: step.stepType,
  }
  const target = await resolveSmsDeliveryTarget({
    workspaceId: props.conversation.workspaceId,
    contactId: props.conversation.contactId,
  })
  if (!target) {
    logger.warn(
      logContext,
      "SMS node has no phone number or SMS number to send through; skipping the step",
    )
    return null
  }
  if (target.kind === "contactInbox") {
    return { contactInbox: target.contactInbox }
  }
  if (step.stepType !== stepTypes.enum.sendText) {
    logger.warn(
      logContext,
      "Only Send Text can be texted to a contact without an SMS conversation; skipping the step",
    )
    return null
  }
  return {
    contactInbox: props.contactInbox,
    smsDirect: { inboxId: target.inboxId, to: target.to },
  }
}

async function runNodeSteps(
  props: ExecuteStepsAndQuickRepliesProps,
  chain: ContinuationChain,
) {
  const {
    details,
    targetType,
    targetId,
    flowVersion,
    triggerNextNode = true,
  } = props
  const quickReplies =
    "quickReplies" in details && details.quickReplies
      ? details.quickReplies
      : []
  const quickReplyCarrier = details.steps
    ? findQuickReplyCarrierStep({
        channel: props.contactInbox.channel,
        steps: details.steps,
      })
    : undefined

  if (quickReplies.length > 0 && !quickReplyCarrier && !props.startFromStepId) {
    logger.warn(
      {
        flowId: flowVersion.flowId,
        flowVersionId: flowVersion.id,
        conversationId: props.conversation.id,
        contactInboxId: props.contactInbox.id,
        channel: props.contactInbox.channel,
        targetNodeId: props.targetNodeId,
      },
      "Flow node has quick replies but no attachable carrier step for this channel; skipping quick replies",
    )
  }

  // Loop guard: cap how many times a single node runs within one uninterrupted pass.
  // Only a real node entry is counted (no startFromStepId — mid-node re-dispatches reuse
  // the same count). The counter rides the job payload and resets when the flow pauses for
  // the user (wait / getUserData resume from a fresh payload), so only instant cycles add up.
  let nodeVisits = props.nodeVisits
  if (!props.startFromStepId && props.targetNodeId) {
    const count = (props.nodeVisits?.[props.targetNodeId] ?? 0) + 1
    // This node has already run MAX_NODE_EXECUTIONS times in this pass — the flow is cyclic
    // (e.g. node A → node B → node A). Stop here instead of sending forever, and log the
    // cycle (the nodeVisits map) so the misconfigured flow can be found.
    if (count > MAX_NODE_EXECUTIONS) {
      logger.warn(
        {
          nodeId: props.targetNodeId,
          count,
          maxNodeExecutions: MAX_NODE_EXECUTIONS,
          flowId: flowVersion.flowId,
          flowVersionId: flowVersion.id,
          conversationId: props.conversation.id,
          contactInboxId: props.contactInbox.id,
          nodeVisits: props.nodeVisits,
        },
        "Flow node exceeded max executions in one run; stopping to prevent an infinite loop",
      )
      return
    }
    nodeVisits = { ...props.nodeVisits, [props.targetNodeId]: count }
  }

  // A real node entry (not a mid-node re-dispatch) is the one point every entry
  // path funnels through, so it records both "ran this flow" and "entered this
  // node". Written before any step handler runs: a failure throws and the job
  // retries before anything is sent, and the activity key makes the retry (or a
  // second entry) a no-op.
  if (!props.startFromStepId && props.targetNodeId) {
    const occurredAt = new Date()
    await contactActivityService.record({
      entries: [
        {
          activityType: "flowExecuted",
          contactId: props.conversation.contactId,
          occurredAt,
          referenceId: flowVersion.flowId,
          referenceType: "flow",
        },
        {
          activityType: "flowNodeExecuted",
          contactId: props.conversation.contactId,
          occurredAt,
          parentReferenceId: flowVersion.flowId,
          referenceId: props.targetNodeId,
          referenceType: "flowNode",
        },
      ],
      workspaceId: props.conversation.workspaceId,
    })
  }

  if (targetType === "node" && !props.startFromStepId && props.targetNodeId) {
    await clearQuickReplyPendingOnFlowEntry({
      workspaceId: props.conversation.workspaceId,
      conversation: props.conversation,
      contactInboxId: props.contactInbox.id,
      flowId: flowVersion.flowId,
    })
  }

  // run before step
  // Skip startAnotherNode beforeStep for buttons/quickReplies: the edge-following below
  // already navigates to the same target node, so running beforeStep would execute it twice.
  // An openMiniApp beforeStep only says which Mini App the link opened; by the
  // time this runs (on submit) there is nothing left for it to do.
  const skipBeforeStep =
    (targetType === "button" || targetType === "quickReply") &&
    (details.beforeStep?.stepType === stepTypes.enum.startAnotherNode ||
      details.beforeStep?.stepType === stepTypes.enum.openMiniApp)

  // Tracks the comment anchor's state. A `private` anchor is claimed by the
  // first message-producing step and continues marked `spent`; a `public` one
  // is never claimed and stays fully available for every step of the run.
  // Forwarded across every re-enqueued sendFlow job below (see
  // `executeMultipleStepsGenerator`'s `MESSAGE_PRODUCING_STEP_TYPES` check).
  let remainingAnchor = props.commentAnchor
  // Node an earlier step of this node already branched to (carried across this
  // node's step jobs); the Continue edge must not send it again.
  let branchTargetNodeId = props.branchedNodeId

  if (details.beforeStep && !props.startFromStepId && !skipBeforeStep) {
    const beforeResult = await executeMultipleSteps({
      ...props,
      nodeVisits,
      commentAnchor: remainingAnchor,
      steps: [details.beforeStep],
    })
    remainingAnchor = beforeResult?.commentAnchor
  }

  // run steps — one per BullMQ job, re-dispatching for subsequent steps
  if ("steps" in details && details.steps && details.steps.length > 0) {
    const startIdx = props.startFromStepId
      ? details.steps.findIndex((s) => s.id === props.startFromStepId)
      : 0

    if (startIdx === -1) {
      logger.warn(
        {
          startFromStepId: props.startFromStepId,
          targetNodeId: props.targetNodeId,
        },
        "startFromStepId not found in node steps",
      )
      return
    }

    const currentStep = details.steps[startIdx]
    const isContinuingBranchStep = CONTINUES_AFTER_BRANCH_STEP_TYPES.has(
      currentStep.stepType,
    )
    const delivery = await resolveStepDelivery(props, currentStep)
    const result = delivery
      ? await executeMultipleSteps(
          {
            ...props,
            contactInbox: delivery.contactInbox,
            ...(delivery.smsDirect ? { smsDirect: delivery.smsDirect } : {}),
            nodeVisits,
            commentAnchor: remainingAnchor,
            quickReplies:
              quickReplyCarrier?.id === currentStep.id
                ? quickReplies
                : undefined,
            steps: [currentStep],
            precedesStepQuestion: details.steps
              .slice(startIdx + 1)
              .some((s) => s.stepType === stepTypes.enum.getUserData),
          },
          isContinuingBranchStep
            ? { shouldDeferContinuingBranch: true }
            : // A branch that ends this node's run carries the pending continuation.
              { thenSendFlow: props.thenSendFlow },
        )
      : undefined
    remainingAnchor = result?.commentAnchor
    branchTargetNodeId = result?.branchTargetNodeId ?? branchTargetNodeId
    if (result?.delayNextMs) {
      chain.delayNext(result.delayNextMs)
    }
    if (result?.deferredBranch) {
      chain.deferBranch(result.deferredBranch)
    }

    if (
      targetType === "node" &&
      quickReplies.length > 0 &&
      quickReplyCarrier?.id === currentStep.id &&
      result?.status !== "wait" &&
      result?.status !== "retry"
    ) {
      await armQuickReplySettings({
        workspaceId: props.conversation.workspaceId,
        conversation: props.conversation,
        contactInboxId: props.contactInbox.id,
        flowId: flowVersion.flowId,
        flowVersionId: props.useLatestFlowVersion ? null : flowVersion.id,
        nodeId: targetId,
        details,
        metadata: props.metadata,
        sendFrom: props.sendFrom,
      })
    }

    if (result?.status === "wait" || result?.status === "retry") {
      return result
    }

    // A branching step normally ends the node's run at its branch, and that
    // branch took the pending continuation along. These steps branch AND let
    // the flow continue past them (their next step, or the node's Continue
    // edge): the continuation is attached to the branch, so it runs once the
    // branch's chain stops, the branch's messages first.
    if (result?.branched && !isContinuingBranchStep) {
      chain.takeThen()
      return
    }

    const nextIdx = startIdx + 1
    if (nextIdx < details.steps.length) {
      const nextStep = details.steps[nextIdx]
      await chain.enqueue({
        conversationId: props.conversation.id,
        contactInboxId: props.contactInbox.id,
        flowId: flowVersion.flowId,
        flowVersionId: props.useLatestFlowVersion ? undefined : flowVersion.id,
        nodeId: props.targetNodeId,
        targetType:
          targetType === "button" || targetType === "quickReply"
            ? targetType
            : undefined,
        targetId:
          targetType === "button" || targetType === "quickReply"
            ? targetId
            : undefined,
        startFromStepId: nextStep.id,
        branchedNodeId: branchTargetNodeId,
        metadata: props.metadata,
        isBulkBroadcast: props.isBulkBroadcast,
        appointmentId: props.appointmentId,
        trackingContext: props.trackingContext,
        sendFrom: props.sendFrom,
        sentByUserId: props.sentByUserId,
        nodeVisits,
        triggerMessageId: props.triggerMessageId,
        triggerMessageCreatedAt: props.triggerMessageCreatedAt,
        startedByContactMessage: props.startedByContactMessage,
        commentAnchor: remainingAnchor,
        // The continuation keeps the parent's key: a retried parent enqueues a
        // second continuation with another job id, and the conversion step
        // derives its event-mode occurrence from this key.
        flowExecutionKey: isDurableFlowExecutionKey(props.flowExecutionKey)
          ? props.flowExecutionKey
          : undefined,
        origin: webhookChannelOrigin(),
      })
      return
    }
    // Last step — fall through to quickReplies + next-node dispatch
  }

  if (!triggerNextNode) {
    return
  }

  // send next node if exists
  //
  // A tapped button/quickReply resolves its next node through its edge only
  // when its own action is a node jump — or when it has no action at all
  // (`buttonType: null`, `whatsappOptionList`), where the edge is the only
  // routing it has. The canvas keeps type and edge in lockstep: dragging an
  // edge from a button handle rewrites that button to `startAnotherNode`, and
  // deleting the edge clears it back to `null` (`updateButtonRoute` /
  // `createRouteFields` in `flow-config/src/routable-handle.ts`). So a button
  // carrying an `openWebsite` / `startExternalFlow` / `startExternalNode`
  // action can never have been wired to a node on purpose — such an edge is
  // always left over from a config this button has since moved away from, and
  // following it would fire a node the button no longer targets on top of the
  // action it actually has.
  //
  // An `openMiniApp` button is the exception: it keeps its action when an
  // edge is drawn from it, and only reaches this point once the contact has
  // submitted the Mini App, so its edge is where the flow continues.
  //
  // `targetType === "step"` keeps never following an edge, as before.
  const followsEdgeToNextNode =
    targetType === "node" ||
    ((targetType === "button" || targetType === "quickReply") &&
      (details.beforeStep == null ||
        details.beforeStep.stepType === stepTypes.enum.startAnotherNode ||
        details.beforeStep.stepType === stepTypes.enum.openMiniApp))

  let relatedEdge: EdgeSchema | null | undefined = null
  if (followsEdgeToNextNode) {
    relatedEdge = (flowVersion.edges as EdgeSchema[]).find(
      (edge) => edge.sourceHandle === targetId,
    )
  }
  if (!relatedEdge?.target) {
    return
  }

  const nextNode = (flowVersion.nodes as unknown as FlowNode[]).find(
    (node) => node.id === relatedEdge.target,
  )
  // A branch and Continue wired to the same node must send that node once.
  if (nextNode && nextNode.id === branchTargetNodeId) {
    return
  }
  if (nextNode) {
    await chain.enqueue({
      conversationId: props.conversation.id,
      contactInboxId: props.contactInbox.id,
      flowId: flowVersion.flowId,
      flowVersionId: props.useLatestFlowVersion ? undefined : flowVersion.id,
      nodeId: nextNode.id,
      metadata: props.metadata,
      isBulkBroadcast: props.isBulkBroadcast,
      appointmentId: props.appointmentId,
      trackingContext: props.trackingContext,
      sendFrom: props.sendFrom,
      sentByUserId: props.sentByUserId,
      nodeVisits,
      triggerMessageId: props.triggerMessageId,
      triggerMessageCreatedAt: props.triggerMessageCreatedAt,
      startedByContactMessage: props.startedByContactMessage,
      commentAnchor: remainingAnchor,
      origin: webhookChannelOrigin(),
    })
  }
}

type ExecuteMultipleStepsResult = ExecuteStepResult & {
  branched: boolean
  branchTargetNodeId?: string
  /** Set only with `shouldDeferContinuingBranch`: the caller enqueues it. */
  deferredBranch?: DeferredBranchJob
  commentAnchor?: CommentAnchor
}

export async function executeMultipleSteps(
  props: ExecuteMultipleStepsProps,
  options: ExecuteMultipleStepsOptions = {},
): Promise<ExecuteMultipleStepsResult | undefined> {
  const gen = executeMultipleStepsGenerator(props, options)
  let lastResult: ExecuteMultipleStepsResult | undefined

  for await (const result of gen) {
    logger.debug({ result }, "execute multiple steps result")
    if (result?.status === "wait" || result?.status === "retry") {
      return result
    }
    lastResult = result
  }
  return lastResult
}

async function* executeMultipleStepsGenerator(
  props: ExecuteMultipleStepsProps,
  options: ExecuteMultipleStepsOptions,
): AsyncGenerator<ExecuteMultipleStepsResult> {
  const { steps, commentAnchor, ...rest } = props
  // A `private` anchor is claimed by the first message-producing step in this
  // run (however many jobs/nodes it takes to reach one) — see
  // MESSAGE_PRODUCING_STEP_TYPES — and then continues as `spent`. A `public`
  // one is never claimed: see the guard below.
  let anchorAvailable = commentAnchor

  for (const step of steps) {
    // `nodeId` is overloaded: startAnotherNode/startExternalNode store their own jump
    // target in it, while every other step uses it only to tag the message with the node
    // that produced it (flow analytics). Keep the step's own target when present; otherwise
    // stamp the containing node id. Falling straight to `props.targetNodeId` here would make
    // a jump step target its own node and loop forever.
    const stepWithNodeId = {
      ...step,
      nodeId: step.nodeId ?? props.targetNodeId ?? "",
    }

    const isMessageProducingStep = MESSAGE_PRODUCING_STEP_TYPES.has(
      step.stepType as StepType,
    )

    // Every step receives the anchor, not only a message-producing one: a
    // routing step (condition, split traffic, a node jump, a success/error
    // branch, a heavy step's continuation) dispatches the next node itself
    // and must carry the anchor on. Handing it `undefined` made a public-reply
    // flow that starts with a Condition send its reply as a plain DM, which
    // the channel refused and nothing recorded. Only a message-producing step
    // or a hand-off step (`ANCHOR_HANDOFF_STEP_TYPES`) marks a private one
    // spent (below); any other step leaves it for the next message.
    const rawResult = await flowStepHandlers[step.stepType as StepType]?.({
      ...rest,
      commentAnchor: anchorAvailable,
      step: stepWithNodeId,
    })

    // void handlers are treated as implicit success (fire-and-forget, no routing)
    const result = rawResult ?? { status: "success" as const, result: null }

    // Only a `private` anchor is one-shot: Meta allows a single
    // comment_id-anchored DM per comment (a second one fails with "The comment
    // is invalid for a private reply"), so the first message-producing step
    // claims it and everything after takes the normal window-gated path.
    // `POST /{comment-id}/replies` (public) can be called repeatedly, and
    // dropping the anchor after the first step silently rerouted every later
    // step of a public-reply flow into a normal DM — which a comment does not
    // open a messaging window for, so the send was rejected and swallowed by
    // `sendFlowStep`'s catch. Do not "restore" this to consume both channels.
    //
    // A spent `private` anchor keeps travelling rather than being dropped: the
    // channel handler needs it to know this run started from a comment, so a
    // follow-up outside the contact's 24-hour window fails with a readable
    // reason instead of an opaque Send API rejection.
    //
    // The claim happens HERE, after the handler has run, and never on an
    // `error` result. Claiming up-front burned the comment's single anchored DM
    // on a step that ended up sending nothing: a handler can fail before its
    // send (`getUserData` writes its challenge row first, and that DB write can
    // fail), and since `getUserData` declares only `[success, skip]` states an
    // error does not branch — so the loop moved on to the next step with a
    // spent anchor and the guard rejected a follow-up for a private reply that
    // was never actually sent. Must stay after the `await` above; the branch
    // dispatch below reads `anchorAvailable`.
    const handedAnchorOff = ANCHOR_HANDOFF_STEP_TYPES.has(
      step.stepType as StepType,
    )
    if (
      (isMessageProducingStep || handedAnchorOff) &&
      result.status !== "error" &&
      anchorAvailable?.replyChannel === "private" &&
      !anchorAvailable.spent
    ) {
      anchorAvailable = { ...anchorAvailable, spent: true }
    }

    // Route to a connected node based on the step's outcome state
    let branched = false
    let branchTargetNodeId: string | undefined
    let deferredBranch: DeferredBranchJob | undefined
    if (
      ROUTING_STATUSES.has(result.status as StepRoutingStatus) &&
      stepWithNodeId.states &&
      stepWithNodeId.states.length > 0
    ) {
      const targetState = stepWithNodeId.states.find(
        (s) => s.stateType === result.status,
      )
      if (targetState) {
        const connectedNodeId = seekConnectedNode(
          props.flowVersion,
          targetState.id,
        )
        if (connectedNodeId) {
          const job: IntegrationJobRunFlowNode = {
            type: IntegrationJobAction.sendFlow,
            data: {
              conversationId: props.conversation.id,
              contactInboxId: props.contactInbox.id,
              flowId: props.flowVersion.flowId,
              flowVersionId: props.useLatestFlowVersion
                ? undefined
                : props.flowVersion.id,
              nodeId: connectedNodeId,
              metadata: props.metadata,
              isBulkBroadcast: props.isBulkBroadcast,
              appointmentId: props.appointmentId,
              trackingContext: props.trackingContext,
              sendFrom: props.sendFrom,
              sentByUserId: props.sentByUserId,
              nodeVisits: props.nodeVisits,
              triggerMessageId: props.triggerMessageId,
              triggerMessageCreatedAt: props.triggerMessageCreatedAt,
              startedByContactMessage: props.startedByContactMessage,
              commentAnchor: anchorAvailable,
              flowExecutionKey: isDurableFlowExecutionKey(
                props.flowExecutionKey,
              )
                ? props.flowExecutionKey
                : undefined,
              origin: webhookChannelOrigin(),
              thenSendFlow: options.thenSendFlow,
            },
          }
          const jobId = getStateContinuationJobId({
            flowExecutionKey: props.flowExecutionKey,
            nodeVisits: props.nodeVisits,
            sourceStepId: stepWithNodeId.id,
            stateId: targetState.id,
            targetNodeId: connectedNodeId,
          })
          if (
            options.shouldDeferContinuingBranch &&
            CONTINUES_AFTER_BRANCH_STEP_TYPES.has(step.stepType)
          ) {
            deferredBranch = { job, jobId }
          } else if (jobId) {
            await integrationQueue.add(IntegrationJobAction.sendFlow, job, {
              jobId,
              ...flowContinuationJobOptions(props.metadata),
            })
          } else {
            await integrationQueue.add(
              IntegrationJobAction.sendFlow,
              job,
              flowContinuationJobOptions(props.metadata),
            )
          }
          branched = true
          branchTargetNodeId = connectedNodeId
        }
      }
    }

    yield {
      ...result,
      branched,
      branchTargetNodeId,
      deferredBranch,
      commentAnchor: anchorAvailable,
    }
  }
}

/**
 * A poll tap whose stored payload can no longer be found (card too old, rows
 * pruned) must not be a silent no-op: show the Polls list so the contact can
 * pick a poll again.
 */
async function recoverUnresolvedPollTap(props: {
  buttonId: string
  contactInbox: ContactInboxModel
  conversation: ConversationModel
}): Promise<{ handled: true; shouldEnqueueAutomatedResponse: false }> {
  const { buttonId, contactInbox, conversation } = props
  logger.warn(
    {
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      buttonId,
      reason: "poll_tap_unresolved",
    },
    "[poll] poll button payload could not be resolved, sending the Polls list",
  )
  await handlePollTap({
    payload: { type: "poll_list" },
    conversation,
    contactInbox,
  })
  return { handled: true, shouldEnqueueAutomatedResponse: false }
}

async function tryRunRichButtonFallback(props: {
  buttonId: string
  contactInbox: ContactInboxModel
  conversation: ConversationModel
  flowContextId: string
  messageId?: string
}): Promise<
  | { handled: false }
  | { handled: true; shouldEnqueueAutomatedResponse: boolean }
> {
  const { buttonId, contactInbox, conversation, flowContextId, messageId } =
    props
  if (!messageId) {
    logger.warn(
      {
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        contactId: conversation.contactId,
        buttonId,
        reason: "missing_message_id",
      },
      "[rich-response] cannot resolve rich button payload",
    )
  }

  const isPollContext = flowContextId === POLL_FLOW_CONTEXT_ID
  const messageRepository = await createMessageRepository()
  const richResponse = await messageRepository.findRichResponseByButton({
    buttonId,
    contactInboxId: contactInbox.id,
    conversationId: conversation.id,
    messageId,
    // Poll cards stay votable far longer than the default 7-day lookback.
    sinceTime: isPollContext
      ? new Date(Date.now() - POLL_RICH_RESPONSE_LOOKBACK_MS)
      : undefined,
    workspaceId: conversation.workspaceId,
  })

  if (!richResponse) {
    return isPollContext
      ? await recoverUnresolvedPollTap({ buttonId, contactInbox, conversation })
      : { handled: false }
  }

  const entry = richResponse.buttonPayloads[buttonId]
  if (!entry || entry.executionId !== richResponse.executionId) {
    logger.warn(
      {
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        contactId: conversation.contactId,
        buttonId,
        executionId: richResponse.executionId,
        reason: "rich_button_payload_not_found",
      },
      "[rich-response] rich button payload not found",
    )
    return isPollContext
      ? await recoverUnresolvedPollTap({ buttonId, contactInbox, conversation })
      : { handled: false }
  }

  const parsedPayload = richButtonPayloadSchema.safeParse(entry.payload)
  if (!parsedPayload.success || parsedPayload.data.type === "unsupported") {
    logger.warn(
      {
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        contactId: conversation.contactId,
        buttonId,
        executionId: richResponse.executionId,
        reason:
          parsedPayload.success && parsedPayload.data.type === "unsupported"
            ? parsedPayload.data.reason
            : "invalid_rich_button_payload",
      },
      "[rich-response] unsupported rich button payload",
    )
    return { handled: true, shouldEnqueueAutomatedResponse: false }
  }

  if (parsedPayload.data.type === "text") {
    return { handled: true, shouldEnqueueAutomatedResponse: true }
  }

  const tapPayload = parsedPayload.data
  if (
    tapPayload.type === "poll_open" ||
    tapPayload.type === "poll_vote" ||
    tapPayload.type === "poll_list"
  ) {
    await handlePollTap({
      payload: tapPayload,
      conversation,
      contactInbox,
    })
    return { handled: true, shouldEnqueueAutomatedResponse: false }
  }

  await executeRichActions(
    tapPayload.type === "send_flow"
      ? [{ action: "send_flow", flow_id: tapPayload.flowId }]
      : tapPayload.actions,
    {
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      contactId: conversation.contactId,
      contactInboxId: contactInbox.id,
      inboxId: contactInbox.inboxId,
      channel: contactInbox.channel,
      executionId: richResponse.executionId,
      flowContextId,
    },
  )
  return { handled: true, shouldEnqueueAutomatedResponse: false }
}

/**
 * A tapped reply is dispatched to one of two jobs depending on how the channel
 * reported it, but from there the work is identical — only the wording of the
 * logs and analytics differs.
 */
const flowActionHandlers = {
  postback: {
    name: "runFlowPostback",
    triggerType: "contact_postback",
    failedTriggerType: "contact_postback_failed",
  },
  quickReply: {
    name: "runFlowQuickReply",
    triggerType: "contact_quick_reply",
    failedTriggerType: "contact_quick_reply_failed",
  },
} as const

type FlowActionHandler =
  (typeof flowActionHandlers)[keyof typeof flowActionHandlers]

/** `flow:clicked` reports the reply that was tapped, not the job that ran. */
const flowActionClickTypes = {
  [flowActionTargetTypes.button]: "button",
  [flowActionTargetTypes.quickReply]: "quick_reply",
} as const satisfies Record<FlowActionTargetType, string>

async function runFlowAction(
  data: IntegrationJobSendFlowPostback["data"],
  handler: FlowActionHandler,
  options?: FlowExecutionOptions,
) {
  const { conversation, contactInbox } =
    await detectConversationAndContactInbox({
      conversationId: data.conversationId,
      contactInboxId: data.contactInboxId,
    })
  if (isReviewConversationRefused(conversation, "runFlowAction")) {
    return
  }
  // Every tap ends a pending quick reply retry, whatever it then resolves to.
  await clearQuickReplyChallengeOnTap({
    workspaceId: conversation.workspaceId,
    conversation,
  })
  await clearVoiceStepChallengeOnTap({
    workspaceId: conversation.workspaceId,
    channel: contactInbox.channel,
    conversation,
  })
  const flowExecutionKey = resolveFlowExecutionKey(options, {
    ...createFlowActionWarningContext(data),
    handler: handler.name,
  })

  // Bare flow IDs (Messenger ad payloads) are only honored for Messenger
  // conversations. The channel is read from the persisted contactInbox, not
  // from the enqueuer, so no other channel (e.g. webchat) can trigger an
  // arbitrary flow by posting a bare numeric ID.
  const parsedAction = decodeButtonPayload(data.action, {
    allowBareFlowId: contactInbox.channel === "messenger",
  })
  if (!parsedAction) {
    logger.warn(
      createFlowActionWarningContext(data),
      `${handler.name}: could not decode action payload, skipping`,
    )
    return
  }

  // The payload the contact ACTUALLY tapped, as minted by the channel's own
  // encoder. `rawAction` is the decisive field: attribution missing here was
  // never encoded into the button, so the search moves to the send side rather
  // than to the click path. Pair it with the encoder diagnostic in
  // `getButtonTemplate` to tell "never encoded" from "encoded and lost".
  logDiagnostic(
    logger,
    () => ({
      handler: handler.name,
      rawAction: data.action,
      flowId: parsedAction.flowId,
      buttonId: parsedAction.buttonId ?? null,
      contactInboxId: contactInbox.id,
      payloadContactInboxId: parsedAction.contactInboxId ?? null,
      commentAutomationId: parsedAction.commentAutomationId ?? null,
      broadcastId: parsedAction.broadcastId ?? null,
      sequenceStepId: parsedAction.sequenceStepId ?? null,
      channel: contactInbox.channel,
    }),
    `${handler.name}: decoded action payload`,
  )

  const { buttonId } = parsedAction
  if (!buttonId) {
    // A bare flow-ID payload (Messenger ad) can point at a since-deleted or
    // unpublished flow. Resolve it first so a missing flow is a graceful skip
    // rather than a thrown job that retries and dead-letters to no effect.
    try {
      await detectFlowVersion({
        flowId: parsedAction.flowId,
        flowVersionId: parsedAction.flowVersionId,
        workspaceId: conversation.workspaceId,
      })
    } catch (error) {
      if (error instanceof SdkException) {
        logger.warn(
          createFlowActionWarningContext(data),
          `${handler.name}: bare flow ID could not be resolved, skipping`,
        )
        return
      }
      throw error
    }
    await runFlowNode(
      {
        conversationId: data.conversationId,
        contactInboxId: data.contactInboxId,
        flowId: parsedAction.flowId,
        flowVersionId: parsedAction.flowVersionId,
        nodeId: parsedAction.nodeId,
      },
      { flowExecutionKey, scheduledAt: options?.scheduledAt },
    )
    return
  }

  const richButtonResult = await tryRunRichButtonFallback({
    buttonId,
    contactInbox,
    conversation,
    flowContextId: parsedAction.flowId,
    messageId: data.messageId,
  })
  if (richButtonResult.handled) {
    if (richButtonResult.shouldEnqueueAutomatedResponse && data.messageId) {
      await automatedResponseService.enqueue({
        conversationId: conversation.id,
        contactInboxId: contactInbox.id,
        messageId: data.messageId,
        workspaceId: conversation.workspaceId,
      })
    }
    return
  }

  // A payload pins a version only when the run that sent it was pinned, so most
  // taps resolve the flow's *published* version — which a paused, unpublished or
  // deleted flow no longer has. Skip those the way the bare-flow-ID branch above
  // does: a thrown job would only retry and dead-letter, and the tap is already
  // in the past. Anything that is not a resolution failure still propagates so
  // the job can retry.
  let flowVersion: FlowVersionModel
  try {
    const resolved = await detectFlowVersion({
      flowId: parsedAction.flowId,
      flowVersionId: parsedAction.flowVersionId,
      workspaceId: conversation.workspaceId,
    })
    flowVersion = resolved.flowVersion
  } catch (error) {
    if (error instanceof SdkException) {
      logger.warn(
        {
          ...createFlowActionWarningContext(data),
          buttonId,
          flowId: parsedAction.flowId,
          flowVersionId: parsedAction.flowVersionId,
        },
        `${handler.name}: flow version could not be resolved, skipping`,
      )
      return
    }
    throw error
  }

  const nodes = flowVersion.nodes as unknown as FlowNode[]

  // The channel cannot say whether the tap was a step button or a node quick
  // reply, so the flow decides — and drives the target type from here on.
  const target = resolveFlowActionTarget(nodes, buttonId)
  if (!target) {
    logger.warn(
      {
        ...createFlowActionWarningContext(data),
        buttonId,
        flowId: parsedAction.flowId,
        flowVersionId: flowVersion.id,
        commentAutomationId: parsedAction.commentAutomationId ?? null,
      },
      `${handler.name}: action matches no button or quick reply, skipping`,
    )
    return
  }

  const targetNodeId = target.nodeId ?? ""

  const waFlowResponse = data.payload?.waFlowResponse
  if (waFlowResponse && typeof waFlowResponse === "object") {
    const whatsappFlowStep = findWhatsappFlowStepByButtonId(nodes, buttonId)
    if (whatsappFlowStep) {
      await applyWhatsappFlowResponseSideEffects({
        workspaceId: conversation.workspaceId,
        contactId: conversation.contactId,
        contactInbox,
        step: whatsappFlowStep,
        flowResponse: waFlowResponse,
        flowFiles: data.payload?.flowFiles,
        messageId: data.messageId,
      })
    }
  }

  if (data.webhookType !== IntegrationJobAction.messageStatus) {
    await emit(flowEventTypeSchema.enum["flow:clicked"], {
      nodeId: targetNodeId,
      context: {
        workspaceId: conversation.workspaceId,
        contactId: conversation.contactId,
        conversationId: conversation.id,
        channel: contactInbox.channel,
        contactInboxId: contactInbox.id,
      },
      action: {
        flowId: parsedAction.flowId,
        buttonId,
        broadcastId: parsedAction.broadcastId,
        sequenceStepId: parsedAction.sequenceStepId ?? "",
        commentAutomationId: parsedAction.commentAutomationId,
        clickType: flowActionClickTypes[target.targetType],
      },
      occurredAt: new Date(),
    })
  }

  const startTime = Date.now()
  try {
    await runStepsAndQuickReplies({
      conversation,
      contactInbox,
      flowVersion,
      useLatestFlowVersion: true,
      details: target.details,
      targetType: target.targetType,
      targetId: target.details.id,
      targetNodeId,
      ctx: {
        variables: initVariables(),
      },
      // A tap is the contact's message; a delivery-status webhook is not.
      startedByContactMessage:
        data.webhookType !== IntegrationJobAction.messageStatus,
      flowExecutionKey,
      scheduledAt: options?.scheduledAt,
    })
    if (data.messageId) {
      emit("analytics:dashboard", {
        eventType: "message:bot_received",
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        channel: contactInbox.channel,
        inboxId: contactInbox.inboxId,
        messageId: data.messageId,
        occurredAt: new Date(),
        hasResponse: true,
        responseType: "flow",
        routeType: "flow",
        result: "success",
        aiProvider: "none",
        metadata: {
          latency: Date.now() - startTime,
          flowId: parsedAction.flowId,
          triggerContext: {
            triggerSource: "worker",
            triggerHandler: handler.name,
            triggerType: handler.triggerType,
          },
        },
      })
    }
  } catch (error) {
    if (data.messageId) {
      emit("analytics:dashboard", {
        eventType: "message:bot_received",
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        channel: contactInbox.channel,
        inboxId: contactInbox.inboxId,
        messageId: data.messageId,
        occurredAt: new Date(),
        hasResponse: false,
        responseType: "flow",
        routeType: "flow",
        result: "fallback",
        aiProvider: "none",
        metadata: {
          latency: Date.now() - startTime,
          flowId: parsedAction.flowId,
          fallbackReason: "handler_error_to_fallback",
          triggerContext: {
            triggerSource: "worker",
            triggerHandler: handler.name,
            triggerType: handler.failedTriggerType,
          },
        },
      })
    }
    throw error
  }
}

export function runFlowPostback(
  data: IntegrationJobSendFlowPostback["data"],
  options?: FlowExecutionOptions,
) {
  return runFlowAction(data, flowActionHandlers.postback, options)
}

export function runFlowQuickReply(
  data: IntegrationJobSendFlowQuickReply["data"],
  options?: FlowExecutionOptions,
) {
  return runFlowAction(data, flowActionHandlers.quickReply, options)
}
