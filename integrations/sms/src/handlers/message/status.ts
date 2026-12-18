import type { MessageHandlers, ReceivedMessageResult } from "@chatbotx.io/sdk"
import { type SmsAuthValue, smsStatusPayloadSchema } from "../../schema"

/**
 * The worker finds the message and records the status from the job payload
 * itself; it only needs the recipient identity from this result.
 */
export const handleMessageStatus: NonNullable<
  MessageHandlers<SmsAuthValue>["handleMessageStatus"]
> = async ({ data }): Promise<ReceivedMessageResult | null> => {
  const p = smsStatusPayloadSchema.parse(data.payload)
  return await Promise.resolve({
    message: null,
    contact: { sourceId: p.to },
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
  })
}
