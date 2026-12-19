import { broadcastService, contactService } from "@chatbotx.io/business"
import { logProviderErrorForChannel } from "@chatbotx.io/business/error-log"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { BROADCAST_PAYLOAD_TYPE } from "@chatbotx.io/flow-config"
import { SmsNotOptedInError } from "@chatbotx.io/sdk"

/** The failure detail: Error Log text and the removed message's `sendError`. */
export const SMS_NOT_OPTED_IN_ERROR = "Contact has not opted in to SMS"

/** The broadcast recipient's `errorContent` (note the EN DASH, U+2013). */
export const SMS_NOT_OPTED_IN_REASON = "Skipped – not opted in to SMS"

/**
 * The worker's last-line SMS consent gate. A no-op for any other channel; for
 * SMS it re-reads `Contact.smsOptIn` uncached right before the send, so a job
 * enqueued before the contact texted STOP is still blocked.
 *
 * Throws {@link SmsNotOptedInError} (non-retryable) when the contact has not
 * opted in; the caller settles it with `settleSmsNotOptedIn`.
 */
export const assertSmsRecipientOptedIn = async (p: {
  contactInbox: Pick<ContactInboxModel, "channel">
  workspaceId: string
  contactId: string
}): Promise<void> => {
  if (p.contactInbox.channel !== "sms") {
    return
  }
  const optedIn = await contactService.findSmsOptIn({
    workspaceId: p.workspaceId,
    id: p.contactId,
  })
  if (!optedIn) {
    throw new SmsNotOptedInError(SMS_NOT_OPTED_IN_ERROR)
  }
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined

/**
 * The bookkeeping after a send the gate refused (the message row itself is
 * settled by `settleSmsNotOptedIn` in `send-message.ts`, which lives there to
 * avoid an import cycle). Never emits `message:failed`.
 *
 * - a broadcast recipient is marked failed with {@link SMS_NOT_OPTED_IN_REASON}
 *   and nothing else is recorded (its stats are the broadcast's own);
 * - everything else (flows, automations, API, sequences) writes exactly one
 *   Error Log row.
 */
export const recordSmsNotOptedIn = async (p: {
  conversation: { workspaceId: string; contactId: string }
  contactInbox: Pick<ContactInboxModel, "sourceId" | "contactId">
  metadata?: unknown
}): Promise<void> => {
  const metadata = asRecord(p.metadata)
  if (metadata?.type === BROADCAST_PAYLOAD_TYPE) {
    const broadcastId = metadata.broadcastId
    if (typeof broadcastId === "string") {
      await broadcastService.markContactFailed({
        broadcastId,
        contactId: p.contactInbox.contactId,
        reason: SMS_NOT_OPTED_IN_REASON,
      })
    }
    return
  }
  await logProviderErrorForChannel("sms", {
    workspaceId: p.conversation.workspaceId,
    contactId: p.conversation.contactId,
    sourceId: p.contactInbox.sourceId,
    error: new Error(SMS_NOT_OPTED_IN_ERROR),
  })
}
