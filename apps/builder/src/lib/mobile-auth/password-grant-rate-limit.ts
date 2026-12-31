import { isMobileDiscoverAvailable } from "@chatbotx.io/auth/mobile-discover"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"

const MOBILE_TOKEN_PATH_SUFFIX = "/mobile/token"
const MOBILE_DISCOVER_PATH_SUFFIX = "/mobile/discover"
const PASSWORD_GRANT_ACCOUNT_LIMIT = 5
const RETRY_AFTER_PATTERN = /Retry after (\d+)s\./
// Grants that carry no password to guess (an `id_token` is provider-signed), so
// they pass through to better-auth's own per-IP throttle on `/mobile/token`.
const NON_PASSWORD_GRANTS = new Set([
  "refresh_token",
  "exchange_code",
  "id_token",
])

type PasswordGrantBody = {
  grantType?: unknown
  grant_type?: unknown
  email?: unknown
}

type PasswordGrantReadResult =
  | { kind: "invalid" }
  | { kind: "other" }
  | { email: string | null; kind: "password" }

const readPasswordGrant = async (
  request: Request,
  isDiscover: boolean,
): Promise<PasswordGrantReadResult> => {
  try {
    const contentType = request.headers.get("content-type")?.toLowerCase() ?? ""
    let body: PasswordGrantBody
    if (contentType.includes("application/json")) {
      body = (await request.clone().json()) as PasswordGrantBody
    } else {
      const form = await request.clone().formData()
      body = {
        email: form.get("email"),
        grantType: form.get("grantType") ?? form.get("grant_type"),
      }
    }
    // `/mobile/discover` has no grant type: it always carries a password.
    const grantType = isDiscover
      ? "password"
      : (body.grantType ?? body.grant_type)
    if (typeof grantType === "string" && NON_PASSWORD_GRANTS.has(grantType)) {
      return { kind: "other" }
    }
    if (grantType !== "password") {
      return { kind: "invalid" }
    }
    return {
      kind: "password",
      email:
        typeof body.email === "string" ? body.email.trim().toLowerCase() : null,
    }
  } catch {
    return { kind: "invalid" }
  }
}

/**
 * Throttles the `password` grant of `POST /api/auth/mobile/token` and
 * `POST /api/auth/mobile/discover` the same way `/sign-in/email` is throttled,
 * since it is the same credential-guessing surface. Both paths share one bucket
 * per email, so using the two does not add guesses.
 *
 * Returns a 429 response when limited, `undefined` otherwise. That includes
 * every other grant and path, which carry no password to guess, and
 * `/mobile/discover` where it is not available: better-auth answers it with 404,
 * so it must not use up the email's sign-in attempts.
 */
export const rateLimitMobilePasswordGrant = async (
  request: Request,
  pathname: string,
): Promise<Response | undefined> => {
  const normalizedPathname =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname
  const isDiscover = normalizedPathname.endsWith(MOBILE_DISCOVER_PATH_SUFFIX)
  if (
    request.method !== "POST" ||
    !(isDiscover || normalizedPathname.endsWith(MOBILE_TOKEN_PATH_SUFFIX))
  ) {
    return
  }
  if (isDiscover && !isMobileDiscoverAvailable(request.headers)) {
    return
  }
  const passwordGrant = await readPasswordGrant(request, isDiscover)
  if (passwordGrant.kind === "other") {
    return
  }
  if (passwordGrant.kind === "invalid") {
    return Response.json(
      {
        code: "BAD_REQUEST",
        message: "Invalid password grant request",
      },
      { status: 400 },
    )
  }
  try {
    if (passwordGrant.email) {
      await assertApiNotRateLimited({
        scope: "mobile-token-password-account-rate-limit",
        key: passwordGrant.email,
        limit: PASSWORD_GRANT_ACCOUNT_LIMIT,
      })
    }
  } catch (error) {
    if (
      error instanceof ChatbotXException &&
      error.code === "tooManyRequests"
    ) {
      const retryAfter = error.message.match(RETRY_AFTER_PATTERN)?.[1]
      return Response.json(
        {
          code: "TOO_MANY_REQUESTS",
          message: "Too many sign-in attempts. Please try again later.",
        },
        {
          status: 429,
          headers: retryAfter ? { "Retry-After": retryAfter } : undefined,
        },
      )
    }
    throw error
  }
}
