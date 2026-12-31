import { isMobileDiscoverAvailable } from "@chatbotx.io/auth/mobile-discover"
import { after } from "next/server"
import { z } from "zod"
import { sendSharedPasswordResets } from "@/lib/mobile-auth/shared-password-reset"
import {
  type ApiRateLimitScope,
  checkApiRateLimit,
} from "@/lib/rate-limit/api-rate-limit"
import {
  getGuestClientIp,
  UNKNOWN_CLIENT_IP,
} from "@/lib/rate-limit/guest-rate-limit"
import { safeJsonParse } from "@/lib/serialize"

const LIMIT_WINDOW_SECONDS = 15 * 60
// One request mails every whitelabel of the address.
const LIMIT_PER_EMAIL = 3
const DAY_SECONDS = 24 * 60 * 60
const LIMIT_PER_EMAIL_PER_DAY = 10
const LIMIT_PER_IP = 20
// Callers behind a proxy that sets no client-IP header all share one bucket,
// so it needs head-room, but must still exist.
const LIMIT_UNKNOWN_IP = 200

const passwordResetRequest = z.object({
  email: z.string().trim().toLowerCase().max(320).pipe(z.email()),
})

const tooManyRequests = async (props: {
  scope: ApiRateLimitScope
  key: string
  limit: number
  windowSeconds: number
}): Promise<Response | undefined> => {
  const { limited, retryAfter } = await checkApiRateLimit(props)
  if (!limited) {
    return
  }
  return Response.json(
    {
      code: "TOO_MANY_REQUESTS",
      message: "Too many password reset requests. Please try again later.",
    },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  )
}

/**
 * Password reset of the shared white-label mobile app, on the platform host
 * only. The answer is the same whether or not the email has an account, and is
 * sent before the accounts are even looked up.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isMobileDiscoverAvailable(request.headers)) {
    return Response.json(
      { code: "NOT_FOUND", message: "Not found" },
      { status: 404 },
    )
  }

  const clientIp = getGuestClientIp(request.headers)
  const ipLimited = await tooManyRequests({
    scope: "mobile-password-reset-ip-rate-limit",
    key: clientIp,
    limit: clientIp === UNKNOWN_CLIENT_IP ? LIMIT_UNKNOWN_IP : LIMIT_PER_IP,
    windowSeconds: LIMIT_WINDOW_SECONDS,
  })
  if (ipLimited) {
    return ipLimited
  }

  const body = passwordResetRequest.safeParse(await safeJsonParse(request))
  if (!body.success) {
    return Response.json(
      { code: "INVALID_EMAIL", message: "Invalid email" },
      { status: 400 },
    )
  }
  const { email } = body.data
  // In order: a request the short window refuses does not use up the daily one.
  const emailLimited =
    (await tooManyRequests({
      scope: "mobile-password-reset-email-rate-limit",
      key: email,
      limit: LIMIT_PER_EMAIL,
      windowSeconds: LIMIT_WINDOW_SECONDS,
    })) ??
    (await tooManyRequests({
      scope: "mobile-password-reset-email-daily-rate-limit",
      key: email,
      limit: LIMIT_PER_EMAIL_PER_DAY,
      windowSeconds: DAY_SECONDS,
    }))
  if (emailLimited) {
    return emailLimited
  }

  after(() => sendSharedPasswordResets(email))
  return Response.json({ success: true })
}
