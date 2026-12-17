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

/** How many proxies one channel may list; matches the integration's cap. */
export const ZALO_PERSONAL_MAX_PROXIES = 10

const proxyUrlListSchema = z
  .array(proxyUrlSchema)
  .min(1)
  .max(ZALO_PERSONAL_MAX_PROXIES)

export const zaloPersonalTestProxyRequest = z.object({
  proxyUrl: proxyUrlSchema
    .optional()
    .describe(
      "One proxy to test. Use `proxyUrls` to test several at once; give one of the two.",
    ),
  proxyUrls: proxyUrlListSchema
    .optional()
    .describe(
      "Up to 10 proxies to test at once, each like `proxyUrl`. Each counts towards the rate limit.",
    ),
})

export const zaloPersonalSetProxyRequest = zaloPersonalAccountIdRequest.extend({
  proxyUrls: proxyUrlListSchema
    .nullable()
    .optional()
    .describe(
      "The channel's proxies in order of preference (`http://user:password@host:port`, up to 10), or `null` to remove them all (stops old message sync). The first working one is used; when it dies the channel moves to the next working one. Never returned by the API.",
    ),
  proxyUrl: proxyUrlSchema
    .nullable()
    .optional()
    .describe(
      "Deprecated: a list of one proxy; use `proxyUrls`. `null` removes the proxies. Give `proxyUrls` or `proxyUrl`.",
    ),
})

/** The intervals a channel can retry its dead proxies at, in minutes. */
export const ZALO_PERSONAL_PROXY_RETRY_OPTIONS = [5, 15, 30, 60] as const

export const zaloPersonalSetProxyRetryRequest =
  zaloPersonalAccountIdRequest.extend({
    retryAfterMinutes: z
      .union([z.literal(5), z.literal(15), z.literal(30), z.literal(60)])
      .nullable()
      .describe(
        "When every proxy of the channel is dead (`lastError: proxy_unreachable`), test them again every this many minutes (5, 15, 30 or 60) and resume on the first that answers. `null`: never; the channel waits until someone fixes it.",
      ),
  })

export const zaloPersonalStartQrLoginRequest = z.object({
  accountId: zodBigintAsString()
    .optional()
    .describe(
      "Re-scan this account (id from `zaloPersonal.list`): the login goes through the account's own proxy. Leave out to connect a new account.",
    ),
})
