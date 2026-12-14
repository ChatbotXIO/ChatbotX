import { recordTiktokContactEvent } from "@chatbotx.io/business"
import type { SendTiktokEventSchema } from "@chatbotx.io/flow-config"
import { createId } from "@chatbotx.io/utils"
import { resolveContactVariablesDeep } from "@chatbotx.io/variables"
import { logger } from "../../../lib/logger"
import { isDurableFlowExecutionKey } from "../../flow-execution-key"
import type { ExecuteStepProps } from "../flow-utils"
import type { ExecuteStepResult } from "../step"

/** Why the step took its error path; shown in the flow run log. */
export const tiktokEventStepErrors = {
  notConnected: "tiktok_events_not_connected",
  noCustomerIdentity: "tiktok_events_no_customer_identity",
  invalidValue: "tiktok_events_invalid_value",
  sendFailed: "tiktok_events_send_failed",
  recordFailed: "tiktok_events_record_failed",
} as const

/**
 * What makes one run of the step one TikTok event. With an order id, that
 * order is reported once by this step however often it runs. Without one, a
 * run is one event: retries of the same job share its key; a run that has no
 * durable job id gets a fresh key (a retry may then report twice).
 */
export const tiktokEventStepKey = (input: {
  stepId: string
  contactInboxId: string
  orderId: string | undefined
  flowExecutionKey: string | undefined
}): string => {
  if (input.orderId) {
    return `flow-step:${input.stepId}:order:${input.orderId}`
  }
  const run = isDurableFlowExecutionKey(input.flowExecutionKey)
    ? input.flowExecutionKey
    : `once:${createId()}`
  return `flow-step:${input.stepId}:run:${run}:${input.contactInboxId}`
}

const errorResult = (errorMessage: string): ExecuteStepResult => ({
  status: "error",
  result: null,
  errorMessage,
})

/** Flow step "Send TikTok event": reports the contact to the TikTok pixel. */
export async function handleSendTiktokEventStep(
  props: ExecuteStepProps<SendTiktokEventSchema>,
): Promise<ExecuteStepResult> {
  const { contactInbox, conversation, step, sentByUserId } = props
  try {
    const resolved = await resolveContactVariablesDeep(
      conversation.contactId,
      {
        value: step.value ?? "",
        currency: step.currency ?? "",
        orderId: step.orderId ?? "",
      },
      { contactInbox, conversation, sentByUserId },
    )
    const orderId = resolved.orderId.trim() || undefined
    const outcome = await recordTiktokContactEvent({
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      eventName: step.eventName,
      value: resolved.value,
      currency: resolved.currency,
      orderId,
      eventKey: tiktokEventStepKey({
        stepId: step.id,
        contactInboxId: contactInbox.id,
        orderId,
        flowExecutionKey: props.flowExecutionKey,
      }),
    })
    if (outcome.status === "refused") {
      return errorResult(tiktokEventStepErrors[outcome.reason])
    }
    switch (outcome.state) {
      // Stored: sent now, or by the sweeper if its queueing failed.
      case "queued":
      case "recorded":
      case "sent":
        return { status: "success", result: null }
      // An earlier run of the same event ended without reaching TikTok.
      case "failed":
        return errorResult(tiktokEventStepErrors.sendFailed)
      case "skipped":
        return errorResult(tiktokEventStepErrors.notConnected)
      default: {
        const unreachable: never = outcome.state
        throw new Error(`Unhandled TikTok event state: ${String(unreachable)}`)
      }
    }
  } catch (error) {
    logger.warn(
      {
        err: error,
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        stepId: step.id,
      },
      "Failed to record TikTok event flow step",
    )
    return errorResult(tiktokEventStepErrors.recordFailed)
  }
}
