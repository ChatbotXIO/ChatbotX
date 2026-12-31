import type { GuardedGetFailure } from "@chatbotx.io/utils/net/guarded-get"
import { ZaloException } from "./exception"

/**
 * Domains Zalo serves attachments from. The URLs come from the webhook body,
 * so the OA access token is only sent to these hosts (or their subdomains)
 * over https; any other URL is still downloaded, but without the token.
 */
export const ZALO_ATTACHMENT_DOMAINS = [
  "zdn.vn",
  "zadn.vn",
  "zalo.me",
  "zaloapp.com",
] as const

/** The message never holds the URL (it may carry a token). */
export const failZaloDownload = (
  failure: GuardedGetFailure,
  cause?: unknown,
): ZaloException =>
  new ZaloException(
    `Failed to fetch file: ${failure}`,
    undefined,
    undefined,
    undefined,
    undefined,
    cause,
  )
