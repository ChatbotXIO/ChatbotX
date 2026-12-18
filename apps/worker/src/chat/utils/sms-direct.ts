import { channelTypes } from "@chatbotx.io/database/partials"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { distributedStore } from "@chatbotx.io/redis"
import type { SmsDirectDelivery } from "@chatbotx.io/worker-config"

/**
 * The identity a direct SMS is sent to: the run's contact inbox (so the
 * contact, its opt-in and the message row stay the flow contact's) pointed at
 * the SMS inbox and the phone number. Never stored: no SMS contact inbox is
 * created for a direct send.
 */
export const toSmsDirectContactInbox = (
  contactInbox: ContactInboxModel,
  smsDirect: SmsDirectDelivery,
): ContactInboxModel => ({
  ...contactInbox,
  inboxId: smsDirect.inboxId,
  channel: channelTypes.enum.sms,
  sourceId: smsDirect.to,
  sourceUserId: null,
  sourceUsername: null,
  threadControlState: null,
  lastIncomingMessageAt: null,
})

/**
 * Twilio reports a delivery status by message SID and recipient phone. A
 * direct SMS has no contact inbox for that phone, so the SID is mapped to the
 * contact inbox holding the message. A week covers any late status; after it
 * a status is simply not found, as for any unknown message.
 */
const SMS_DIRECT_TTL_SECONDS = 7 * 24 * 60 * 60

export type SmsDirectMessageRef = {
  workspaceId: string
  contactInboxId: string
}

const smsDirectKey = (messageSid: string) => `sms:direct:${messageSid}`

export const rememberSmsDirectMessage = async (
  messageSid: string,
  ref: SmsDirectMessageRef,
): Promise<void> => {
  await distributedStore.put(
    smsDirectKey(messageSid),
    ref,
    SMS_DIRECT_TTL_SECONDS,
  )
}

export const findSmsDirectMessage = async (
  messageSid: string,
): Promise<SmsDirectMessageRef | null> =>
  await distributedStore.get<SmsDirectMessageRef>(smsDirectKey(messageSid))
