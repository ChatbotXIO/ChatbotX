import { formatMetaMessageText } from "@chatbotx.io/utils/meta-text-formatting"
import {
  type RateUsage,
  rateUsageFromHeaders,
} from "@chatbotx.io/utils/meta-usage"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { instagramGraphClient } from "../lib/http-client"
import type {
  InstagramAuthValue,
  InstagramSendMessageRequest,
  InstagramSendMessageResponse,
} from "../schema"

/** The Send API answer, with the budget reading of its response headers when it had one. */
export type SentMessageResponse = InstagramSendMessageResponse & {
  rateUsage?: RateUsage
}

export const sendMessage = (
  auth: InstagramAuthValue,
  payload: InstagramSendMessageRequest,
): Promise<SentMessageResponse> => {
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/me/messages`
  const { message } = payload

  return rescue(endpoint, async () => {
    const { data, headers } =
      await instagramGraphClient.postWithHeaders<InstagramSendMessageResponse>(
        endpoint,
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${auth.tokens.accessToken}`,
          },
          json: message
            ? { ...payload, message: formatMetaMessageText(message) }
            : payload,
          retry: 0,
        },
      )
    const rateUsage = rateUsageFromHeaders(headers)
    return rateUsage ? { ...data, rateUsage } : data
  })
}
