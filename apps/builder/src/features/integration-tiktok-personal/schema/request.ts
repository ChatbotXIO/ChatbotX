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

/**
 * One proxy per channel: the account owner connects the same proxy on the
 * phone and signs in to TikTok there first, so TikTok already knows its
 * address when the QR login comes from it (a spare would be an address
 * TikTok never saw, which it holds for an identity check). The integration
 * still reads lists saved before this.
 */
export const TIKTOK_PERSONAL_MAX_PROXIES = 1

const proxyUrlListSchema = z
  .array(proxyUrlSchema)
  .min(1)
  .max(TIKTOK_PERSONAL_MAX_PROXIES)

export const tiktokPersonalStartQrLoginRequest = z.object({
  proxyUrls: proxyUrlListSchema
    .optional()
    .describe(
      "Required for a new account: one proxy, as a list of one. The QR login, and every later TikTok call of the account, goes out through it, so TikTok sees the sign-in from the proxy's address (a login from the server's foreign data centre is held for review and never completes). Have the account owner connect the same proxy on the phone and sign in to TikTok there first, so TikTok already knows the address and does not ask to verify the owner (`status: verify`). Test it first with `tiktokPersonal.testProxy`. Leave out only with `accountId` of an account that already has a proxy.",
    ),
  accountId: zodBigintAsString()
    .optional()
    .describe(
      "Re-scan this account (id from `tiktokPersonal.list`): without `proxyUrls` the login goes through the account's own proxies.",
    ),
})

export const tiktokPersonalVerifyQrLoginActions = z.enum([
  "choose",
  "submit",
  "resend",
  "back",
])

/** Longest code or password accepted; matches the integration's cap. */
const TIKTOK_PERSONAL_MAX_VERIFY_VALUE_LENGTH = 128

export const tiktokPersonalVerifyQrLoginRequest = tiktokPersonalQrLoginIdRequest
  .extend({
    action: tiktokPersonalVerifyQrLoginActions.describe(
      "`choose`: open one of `verify.methods` (give `method`); for an email or a phone TikTok sends a code right away. `submit`: send the code or password (give `value`). `resend`: ask TikTok for a new code. `back`: back to the list of methods.",
    ),
    method: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("With `choose`: the `index` of a method in `verify.methods`."),
    value: z
      .string()
      .trim()
      .min(1)
      .max(TIKTOK_PERSONAL_MAX_VERIFY_VALUE_LENGTH)
      .optional()
      .describe(
        "With `submit`: the code TikTok sent (email or SMS), the authenticator code, or the account's TikTok password. Used once to answer TikTok, never stored or returned.",
      ),
  })
  .superRefine((input, context) => {
    if (input.action === "choose" && input.method === undefined) {
      context.addIssue({
        code: "custom",
        path: ["method"],
        message: "choose needs method",
      })
    }
    if (input.action === "submit" && input.value === undefined) {
      context.addIssue({
        code: "custom",
        path: ["value"],
        message: "submit needs value",
      })
    }
  })

export const tiktokPersonalTestProxyRequest = z.object({
  proxyUrls: proxyUrlListSchema.describe(
    "The proxy to test, as a list of one. It counts towards the rate limit.",
  ),
})

export const tiktokPersonalSetProxyRequest =
  tiktokPersonalAccountIdRequest.extend({
    proxyUrls: proxyUrlListSchema.describe(
      "The channel's proxy, as a list of one: every TikTok call of the account goes through it. A channel always keeps one.",
    ),
  })

export const tiktokPersonalSetHistorySyncRequest =
  tiktokPersonalAccountIdRequest.extend({
    enabled: z.boolean().describe("Turn old message sync on or off."),
    aiReadsSyncedHistory: z
      .boolean()
      .optional()
      .describe(
        "Only when enabling: let the AI read the synced old messages. Left out, the account keeps its current choice (false until set).",
      ),
  })
