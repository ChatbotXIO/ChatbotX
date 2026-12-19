import {
  type Context,
  contentTypes,
  type IncomingMessage,
  messageTypes,
  type ReceivedMessageResult,
} from "@chatbotx.io/sdk"
import { detectSmsConsent } from "../../consent"
import { twilioCredsFromSmsAuth } from "../../lib/context"
import { type SmsAuthValue, smsInboundPayloadSchema } from "../../schema"
import { downloadSmsMedia } from "./media"

export const receiveMessage = async ({
  ctx,
  data,
}: {
  ctx: Context<SmsAuthValue>
  data: {
    integrationType: string
    integrationIdentifier: string
    payload: unknown
  }
}): Promise<ReceivedMessageResult> => {
  const p = smsInboundPayloadSchema.parse(data.payload)
  const attachments =
    p.media.length > 0
      ? await downloadSmsMedia(ctx, await twilioCredsFromSmsAuth(ctx.auth), p)
      : []

  const message: IncomingMessage = {
    sourceId: p.messageSid,
    messageType: messageTypes.enum.incoming,
    contentType: contentTypes.enum.text,
    text: p.body,
    attachments,
  }

  return {
    message,
    contact: { sourceId: p.from, phoneNumber: p.from },
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    smsConsent: detectSmsConsent({ body: p.body, optOutType: p.optOutType }),
  }
}
