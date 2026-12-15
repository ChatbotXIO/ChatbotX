import type { Context } from "@chatbotx.io/sdk"
import { formatMetaMessageText } from "@chatbotx.io/utils/meta-text-formatting"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import {
  CHANNEL_ORDER_LOCALE,
  CHANNEL_ORDER_SHARES_EDGE,
  type ChannelOrderLookup,
  channelOrderLookupSchema,
} from "../lib/channel-order"
import { facebookGraphClient } from "../lib/http-client"
import type {
  FacebookSendMessageRequest,
  FacebookSendMessageResponse,
  MessengerAuthValue,
} from "../schema"

export const sendMessage = (
  auth: MessengerAuthValue,
  payload: FacebookSendMessageRequest,
): Promise<FacebookSendMessageResponse> => {
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/me/messages`
  const { message } = payload

  return rescue(endpoint, () =>
    facebookGraphClient.post<FacebookSendMessageResponse>(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: message
        ? { ...payload, message: formatMetaMessageText(message) }
        : payload,
      retry: 0,
    }),
  )
}

const CHANNEL_ORDER_LOOKUP_TIMEOUT_MS = 5000

/**
 * The `shares` of one message, in English, to tell whether it is an order.
 * Never requests `template`. A reply of an unexpected shape throws a `ZodError`.
 */
export const getMessageShares = async (props: {
  ctx: Context<MessengerAuthValue>
  mid: string
}): Promise<ChannelOrderLookup> => {
  const { ctx, mid } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth.metadata
  const endpoint = `${version}/${mid}`

  const response = await rescue(endpoint, () =>
    facebookGraphClient.get<unknown>(endpoint, {
      headers: { Authorization: `Bearer ${ctx.auth.tokens.accessToken}` },
      searchParams: {
        locale: CHANNEL_ORDER_LOCALE,
        fields: CHANNEL_ORDER_SHARES_EDGE,
      },
      timeout: CHANNEL_ORDER_LOOKUP_TIMEOUT_MS,
      retry: 1,
    }),
  )
  return channelOrderLookupSchema.parse(response)
}
