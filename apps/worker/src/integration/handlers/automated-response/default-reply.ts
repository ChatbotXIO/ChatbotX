import { defaultReplyThrottleService, flowService } from "@chatbotx.io/business"
import type { DefaultReplyFrequency } from "@chatbotx.io/database/partials"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { webhookChannelOrigin } from "@chatbotx.io/events/context"
import {
  type BotResponseTrackingContext,
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import type { JobsOptions } from "bullmq"
import { logger } from "../../../lib/logger"
import { rethrowReplyReadError } from "./reply-read"

/**
 * Result of {@link triggerDefaultReplyFlow}:
 * - `triggered` — the flow was enqueued.
 * - `throttled` — a flow is configured and valid, but the workspace's
 *   activation-frequency window is still open for this contact/channel.
 * - `skipped` — no flow is configured, or the configured flow is invalid /
 *   inactive (never consumes a throttle window).
 */
export const defaultReplyTriggerResults = [
  "triggered",
  "throttled",
  "skipped",
] as const
export type DefaultReplyTriggerResult =
  (typeof defaultReplyTriggerResults)[number]

/**
 * The workspace's Default Reply flow when it can run: configured, active and
 * published. `null` (logged) otherwise.
 */
export async function findRunnableDefaultReplyFlow(props: {
  workspaceId: string
  defaultReplyFlowId: string | null | undefined
}): Promise<{ id: string } | null> {
  const { workspaceId, defaultReplyFlowId } = props
  if (!defaultReplyFlowId) {
    return null
  }

  const flow = await flowService.findBy({
    workspaceId,
    id: defaultReplyFlowId,
  })

  if (!(flow?.active && flow.currentVersionId)) {
    logger.warn(
      { workspaceId, defaultReplyFlowId },
      "[default-reply] configured default reply flow is missing, inactive, or has no published version",
    )
    return null
  }
  return flow
}

/** Enqueues the Default Reply flow as started by the contact's message. */
export async function enqueueDefaultReplyFlow(
  props: {
    flowId: string
    conversationId: string
    contactInboxId: string
    triggerMessageId?: string
    triggerMessageCreatedAt?: Date
    trackingContext?: BotResponseTrackingContext
  },
  opts?: JobsOptions,
): Promise<void> {
  const job = {
    type: IntegrationJobAction.sendFlow,
    data: {
      conversationId: props.conversationId,
      contactInboxId: props.contactInboxId,
      flowId: props.flowId,
      triggerMessageId: props.triggerMessageId,
      triggerMessageCreatedAt: props.triggerMessageCreatedAt,
      startedByContactMessage: true,
      origin: webhookChannelOrigin(),
      trackingContext: props.trackingContext,
    },
  }
  if (opts) {
    await integrationQueue.add(IntegrationJobAction.sendFlow, job, opts)
    return
  }
  await integrationQueue.add(IntegrationJobAction.sendFlow, job)
}

export async function triggerDefaultReplyFlow(props: {
  /** Only safe when no AI provider has been attempted. */
  retryLookup?: boolean
  workspaceId: string
  defaultReplyFlowId: string | null | undefined
  defaultReplyFrequency: DefaultReplyFrequency
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  triggerMessageId?: string
  triggerMessageCreatedAt?: Date
  trackingContext?: BotResponseTrackingContext
}): Promise<DefaultReplyTriggerResult> {
  const {
    workspaceId,
    defaultReplyFlowId,
    defaultReplyFrequency,
    conversation,
    contactInbox,
    triggerMessageId,
    triggerMessageCreatedAt,
    trackingContext,
  } = props

  const flow = await findRunnableDefaultReplyFlow({
    workspaceId,
    defaultReplyFlowId,
  }).catch(props.retryLookup ? rethrowReplyReadError : undefined)
  if (!flow) {
    return "skipped"
  }

  const claim = await defaultReplyThrottleService.tryAcquire({
    workspaceId,
    contactInboxId: contactInbox.id,
    frequency: defaultReplyFrequency,
  })
  if (claim.result === "denied") {
    logger.debug(
      { workspaceId, contactInboxId: contactInbox.id, defaultReplyFrequency },
      "[default-reply] throttled: activation window still open for this contact",
    )
    return "throttled"
  }

  try {
    await enqueueDefaultReplyFlow({
      flowId: flow.id,
      conversationId: conversation.id,
      contactInboxId: contactInbox.id,
      triggerMessageId,
      triggerMessageCreatedAt,
      trackingContext,
    })
  } catch (error) {
    // Roll back only a claim we actually own — a `bypassed` claim (Postgres
    // fail-open) has no row of ours, and releasing anyway could delete a window
    // claimed by a concurrent worker.
    if (claim.result === "acquired") {
      await defaultReplyThrottleService.release({
        workspaceId,
        contactInboxId: contactInbox.id,
        frequency: defaultReplyFrequency,
        claimId: claim.claimId,
      })
    }
    throw error
  }

  return "triggered"
}
