import {
  readWhatsappOriginErrorDetail,
  THREAD_CONTROL_REJECTION_CODES,
} from "@chatbotx.io/integration-whatsapp"
import { ChannelError } from "@chatbotx.io/sdk"
import { logger } from "../../lib/logger"
import { recoverFromSignal } from "../../meta-business-agent/recovery"
import type { ChannelSendErrorContext } from "./channel-send-error-types"

const isThreadControlRejection = (error: unknown): error is ChannelError =>
  error instanceof ChannelError &&
  THREAD_CONTROL_REJECTION_CODES.has(Number(error.code))

/**
 * Meta rejected our Service send because another responder owns the thread.
 * That is the ground truth the local gate could not know (there is no API for
 * the current owner), so it goes through the recovery table
 * (`serviceSendRejectedNotOwner`): the thread is recorded `serviceRejected` with
 * its owner unknown (the composer locks and automation stays off) and a roles
 * refresh is queued. Both of its answers already hold here: `suppressAutomation`
 * by the recorded state, `stopRetries` because the rejection is non-retryable
 * (`PERMISSION_DENIED`). Always returns `false`: the send error is still shown
 * on the message.
 *
 * Bookkeeping must not mask the send error, so a failure here is only logged.
 */
export async function reconcileThreadControlRejection(
  context: ChannelSendErrorContext,
): Promise<boolean> {
  const { error, contactInbox, conversation } = context
  if (!isThreadControlRejection(error)) {
    return false
  }
  // Meta's fbtrace_id is what its support asks for on a rejected send
  // (Partner Testing Guide §2.2 / §7): log it as a top-level field.
  logger.info(
    {
      contactInboxId: contactInbox.id,
      code: error.code,
      fbtraceId: readWhatsappOriginErrorDetail(error.getOriginError())
        .fbtraceId,
    },
    "WhatsApp Service send rejected: thread not owned",
  )
  try {
    await recoverFromSignal("serviceSendRejectedNotOwner", {
      workspaceId: conversation.workspaceId,
      inboxId: contactInbox.inboxId,
      contactInboxId: contactInbox.id,
      conversationId: conversation.id,
      contactInbox,
    })
  } catch (err) {
    logger.warn(
      { err, contactInboxId: contactInbox.id },
      "Unable to record a rejected service send for conversation routing",
    )
  }
  return false
}
