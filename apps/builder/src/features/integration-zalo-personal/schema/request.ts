import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

/** Zalo keeps a friend request greeting short; longer text is refused here. */
export const ZALO_FRIEND_REQUEST_MESSAGE_MAX = 150

export const zaloPersonalAccountIdRequest = z.object({
  id: zodBigintAsString().describe(
    "Zalo personal account id. Get it from `zaloPersonal.list`.",
  ),
})

export const zaloPersonalQrLoginIdRequest = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe("QR login id from `zaloPersonal.startQrLogin`."),
})

export const zaloPersonalFindUserRequest = zaloPersonalAccountIdRequest.extend({
  phoneNumber: z
    .string()
    .trim()
    .min(8)
    .max(20)
    .describe(
      "Phone number to look up on Zalo, national (0912…) or international (+84912…) form.",
    ),
})

export const zaloPersonalFriendRequestRequest =
  zaloPersonalAccountIdRequest.extend({
    userId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .describe(
        "Zalo user id to befriend: a contact's channel id, or `user.userId` from `zaloPersonal.findUser`.",
      ),
    message: z
      .string()
      .trim()
      .min(1)
      .max(ZALO_FRIEND_REQUEST_MESSAGE_MAX)
      .describe("Greeting sent with the friend request (required by Zalo)."),
  })

export const zaloPersonalSetHistorySyncRequest =
  zaloPersonalAccountIdRequest.extend({
    enabled: z.boolean().describe("Turn old message sync on or off."),
    aiReadsSyncedHistory: z
      .boolean()
      .optional()
      .describe(
        "Only when enabling: let the AI read the synced old messages. Left out, the account keeps its current choice (false until set).",
      ),
  })

const HTTP_URL_PREFIX = /^https?:\/\//i

/**
 * A forward proxy URL. Checked loosely here (scheme, length); the server
 * parses it fully and never echoes it back, since it holds a password.
 */
const proxyUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .regex(HTTP_URL_PREFIX, "Use http://user:password@host:port")
  .describe(
    "Forward proxy that accepts CONNECT, in a Vietnamese network: `http://user:password@host:port` (or `https://`). Never returned by the API.",
  )

export const zaloPersonalTestProxyRequest = z.object({
  proxyUrl: proxyUrlSchema,
})

export const zaloPersonalSetProxyRequest = zaloPersonalAccountIdRequest.extend({
  proxyUrl: proxyUrlSchema
    .nullable()
    .describe(
      "The channel's proxy (`http://user:password@host:port`), or `null` to remove it (stops old message sync). Never returned by the API.",
    ),
})

export const zaloPersonalStartQrLoginRequest = z.object({
  accountId: zodBigintAsString()
    .optional()
    .describe(
      "Re-scan this account (id from `zaloPersonal.list`): the login goes through the account's own proxy. Leave out to connect a new account.",
    ),
})
