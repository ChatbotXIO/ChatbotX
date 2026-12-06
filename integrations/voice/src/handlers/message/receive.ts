import {
  type Context,
  contentTypes,
  type IncomingMessage,
  messageTypes,
  type ReceivedMessageResult,
} from "@chatbotx.io/sdk"
// Web Crypto, not `node:crypto`: this module is reachable from the builder's Edge graph.
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import {
  isDialableCallerId,
  type VoiceAuthValue,
  voiceCallStartSourceId,
  voiceContactSourceId,
  voiceInboundPayloadSchema,
} from "../../schema"

const textMessage = (sourceId: string, text: string): IncomingMessage => ({
  sourceId,
  messageType: messageTypes.enum.incoming,
  contentType: contentTypes.enum.text,
  text,
  attachments: [],
})

export const receiveMessage = async ({
  data,
}: {
  ctx: Context<VoiceAuthValue>
  data: {
    integrationType: string
    integrationIdentifier: string
    payload: unknown
  }
}): Promise<ReceivedMessageResult> => {
  const p = voiceInboundPayloadSchema.parse(data.payload)
  const contact = {
    sourceId: voiceContactSourceId(p),
    phoneNumber: isDialableCallerId(p.from) ? p.from : undefined,
  }
  const at = String(p.at ?? Date.now())

  const result = (
    message: IncomingMessage,
    quickReplyAction: string | null,
  ): ReceivedMessageResult => ({
    message,
    contact,
    postbackAction: null,
    quickReplyAction,
    ref: null,
  })

  switch (p.kind) {
    case "callStarted":
      return result(
        textMessage(voiceCallStartSourceId(p.callId), "Incoming call"),
        null,
      )
    case "speech":
      return result(
        textMessage(`${p.callId}:${await sha256Hex(`${p.text}${at}`)}`, p.text),
        null,
      )
    case "digits":
      return result(
        textMessage(
          `${p.callId}:${await sha256Hex(`digits:${p.digits}${at}`)}`,
          p.digits,
        ),
        p.quickReplyPostback,
      )
    default:
      throw new Error("Unknown voice payload")
  }
}
