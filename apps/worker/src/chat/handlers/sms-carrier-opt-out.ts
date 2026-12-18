import { contactService } from "@chatbotx.io/business"
import { channelTypes } from "@chatbotx.io/database/partials"
import { isSmsCarrierOptOutCode } from "@chatbotx.io/integration-sms/consent"
import { ChannelError } from "@chatbotx.io/sdk"
import { logger } from "../../lib/logger"
import type { ChannelSendErrorContext } from "./channel-send-error-types"

/**
 * Twilio's default STOP filtering refuses the send itself with 21610 (no status
 * callback follows), so mirror the opt-out on the contact here, like the status
 * callback path does. Always returns `false`: the send error is still recorded,
 * and a failed consent write is only logged so it never masks it.
 */
export const reconcileSmsCarrierOptOut = async (
  context: ChannelSendErrorContext,
): Promise<boolean> => {
  const { error, contactInbox, conversation } = context
  if (
    contactInbox.channel !== channelTypes.enum.sms ||
    !(error instanceof ChannelError) ||
    !isSmsCarrierOptOutCode(error.code)
  ) {
    return false
  }
  try {
    await contactService.recordSmsOptOut({
      workspaceId: conversation.workspaceId,
      contactId: contactInbox.contactId,
      phoneNumber: contactInbox.sourceId,
      source: "carrierOptOut",
    })
  } catch (err) {
    logger.error(
      { err, contactId: contactInbox.contactId },
      "Unable to record a carrier SMS opt-out after a rejected send",
    )
  }
  return false
}
