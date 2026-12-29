import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { cookies } from "next/headers"
import { getCurrentUserId } from "@/lib/auth/utils"
import {
  OAUTH_NONCE_COOKIE_PATH,
  oauthCallbackProviderOf,
} from "@/lib/oauth-callback-provider"

const OAUTH_NONCE_COOKIE_PREFIX = "chatbotx_oauth_nonce_"
const OAUTH_NONCE_BYTES = 24
/** The base64url form of a nonce: the only shape `issueOAuthNonce` hands out. */
const OAUTH_NONCE_PATTERN = /^[A-Za-z0-9_-]{32}$/
/** How much of the nonce names its cookie; the value is the whole nonce and its binding digest. */
const OAUTH_NONCE_COOKIE_KEY_LENGTH = 16
/** Also what bounds the cookies one browser holds: every round trip's cookie is gone 10 minutes after it began. */
const OAUTH_NONCE_MAX_AGE_SECONDS = 10 * 60
/**
 * The `state` fields that name what a round trip acts on: the workspace, the
 * flow and every id the callback dispatches on (a reconnected integration, the
 * Conversions API channel and integration — none for a batch —, a comment
 * helper's channel or invite, the publishing network). All of them are bound,
 * so a state edited after its start no longer matches its cookie. `referer` is
 * not: the callback sanitizes it.
 */
export const OAUTH_BOUND_STATE_FIELDS = [
  "workspaceId",
  "flow",
  "reconnectIntegrationId",
  "capiChannel",
  "capiIntegrationId",
  "helperChannelId",
  "helperInviteId",
  "socialProvider",
] as const

export type OAuthBoundField = (typeof OAUTH_BOUND_STATE_FIELDS)[number]

/** The part of an OAuth `state` its nonce is bound to; the start passes the state it sends, the callback the one it read back. */
export type OAuthBoundState = Partial<Record<OAuthBoundField, string | null>>

const bindingSecret = (): string => {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required")
  }
  return secret
}

/**
 * The cookie value: the nonce, then an HMAC (keyed by the server's auth
 * secret, so a cookie planted from a sibling host cannot be made valid) of the
 * callback route, the signed-in user and every bound state field.
 */
const boundNonceValue = async (
  nonce: string,
  provider: string,
  state: OAuthBoundState,
): Promise<string> => {
  const context = JSON.stringify([
    nonce,
    provider,
    (await getCurrentUserId()) ?? "",
    ...OAUTH_BOUND_STATE_FIELDS.map((field) => state[field] ?? ""),
  ])
  const mac = createHmac("sha256", bindingSecret())
    .update(context)
    .digest("base64url")
  return `${nonce}.${mac}`
}

/**
 * The cookie of the round trip that issued `nonce`. One cookie per round trip,
 * so a second connect started in another tab never replaces the first one's.
 */
const oauthNonceCookieName = (nonce: string): string =>
  `${OAUTH_NONCE_COOKIE_PREFIX}${nonce.slice(0, OAUTH_NONCE_COOKIE_KEY_LENGTH)}`

/**
 * Binds an OAuth round trip to the browser that started it.
 *
 * The OAuth `state` is base64 JSON the attacker can also build, so a callback
 * carrying a valid-looking state proves nothing about who initiated it. The
 * nonce goes into the `state` AND into an httpOnly cookie on the originating
 * host; the callback only proceeds when both match (`consumeOAuthNonce`). The
 * white-label relay hands the callback back to that same host before any of this
 * runs, so the cookie is always on the request that gets verified. The cookie
 * also binds the user and the `state` the start sends (`OAuthBoundState`) for
 * the provider's `callbackPath`. Call it from a server action or route handler:
 * a Server Component cannot set cookies.
 */
async function issueOAuthNonce(
  callbackPath: string,
  state: OAuthBoundState,
): Promise<string> {
  const nonce = randomBytes(OAUTH_NONCE_BYTES).toString("base64url")
  const value = await boundNonceValue(
    nonce,
    oauthCallbackProviderOf(callbackPath),
    state,
  )
  ;(await cookies()).set(oauthNonceCookieName(nonce), value, {
    path: OAUTH_NONCE_COOKIE_PATH,
    maxAge: OAUTH_NONCE_MAX_AGE_SECONDS,
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
  })
  return nonce
}

/**
 * The `state` a start sends, with its nonce issued for exactly that state at
 * `callbackPath` (the provider's redirect path). Every start of a legacy
 * JSON-state OAuth flow builds its state through this, so no bound field can
 * be left out of the binding.
 */
export async function withOAuthNonce<State extends OAuthBoundState>(
  callbackPath: string,
  state: State,
): Promise<State & { nonce: string }> {
  return { ...state, nonce: await issueOAuthNonce(callbackPath, state) }
}

/** The presented nonce when it has the issued shape; anything else names no cookie. */
const wellFormedNonce = (presentedNonce: string | undefined): string | null =>
  presentedNonce && OAUTH_NONCE_PATTERN.test(presentedNonce)
    ? presentedNonce
    : null

const valueMatches = (
  storedValue: string | undefined,
  expectedValue: string,
): boolean => {
  if (!storedValue) {
    return false
  }
  const stored = Buffer.from(storedValue)
  const presented = Buffer.from(expectedValue)
  return (
    stored.length === presented.length && timingSafeEqual(stored, presented)
  )
}

/**
 * Whether `presentedNonce` matches its cookie and was issued at this callback
 * route (`provider`, the integration type), for the signed-in user and for this
 * `state`. Single use: the round trip's cookie is dropped whether or not it
 * matched, so a callback can be replayed at most once. Only that round trip's
 * cookie is touched; another tab's connect keeps its own. The deletion only
 * reaches the browser when the response carries cookie mutations — a redirect
 * does, a `notFound()` does not — so callers answer a mismatch with a redirect.
 */
export async function consumeOAuthNonce(
  presentedNonce: string | undefined,
  provider: string,
  state: OAuthBoundState,
): Promise<boolean> {
  const nonce = wellFormedNonce(presentedNonce)
  if (!nonce) {
    return false
  }
  const cookieStore = await cookies()
  const cookieName = oauthNonceCookieName(nonce)
  const storedValue = cookieStore.get(cookieName)?.value
  if (storedValue === undefined) {
    return false
  }
  cookieStore.delete({ name: cookieName, path: OAUTH_NONCE_COOKIE_PATH })
  return valueMatches(
    storedValue,
    await boundNonceValue(nonce, provider, state),
  )
}
