import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const tiktokPersonalAccountIdRequest = z.object({
  id: zodBigintAsString().describe(
    "TikTok personal account id. Get it from `tiktokPersonal.list`.",
  ),
})

export const tiktokPersonalQrLoginIdRequest = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe("QR login id from `tiktokPersonal.startQrLogin`."),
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
    "Forward proxy that accepts CONNECT, in the account owner's country (e.g. a Vietnamese network): `http://user:password@host:port` (or `https://`). Never returned by the API.",
  )

/** How many proxies one channel may list; matches the integration's cap. */
export const TIKTOK_PERSONAL_MAX_PROXIES = 10

const proxyUrlListSchema = z
  .array(proxyUrlSchema)
  .min(1)
  .max(TIKTOK_PERSONAL_MAX_PROXIES)

export const tiktokPersonalStartQrLoginRequest = z.object({
  proxyUrls: proxyUrlListSchema
    .optional()
    .describe(
      "Required for a new account: up to 10 proxies, in order of preference. The QR login, and every later TikTok call of the account, goes out through the first that works, so TikTok sees the sign-in from the proxy's country (a login from the server's foreign data centre is held for review and never completes). Test them first with `tiktokPersonal.testProxy`. Leave out only with `accountId` of an account that already has proxies.",
    ),
  accountId: zodBigintAsString()
    .optional()
    .describe(
      "Re-scan this account (id from `tiktokPersonal.list`): without `proxyUrls` the login goes through the account's own proxies.",
    ),
})

export const tiktokPersonalTestProxyRequest = z.object({
  proxyUrls: proxyUrlListSchema.describe(
    "Up to 10 proxies to test at once. Each counts towards the rate limit.",
  ),
})

export const tiktokPersonalSetProxyRequest =
  tiktokPersonalAccountIdRequest.extend({
    proxyUrls: proxyUrlListSchema.describe(
      "The channel's proxies (up to 10), in order of preference: every TikTok call of the account goes through the first working one, and the channel moves to the next working one when it dies. A channel always keeps at least one.",
    ),
  })
