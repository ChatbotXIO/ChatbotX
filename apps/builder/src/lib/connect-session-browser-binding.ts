import "server-only"
import { cookies } from "next/headers"
import { getOriginFromHeader } from "@/lib/domain"
import { OAUTH_NONCE_COOKIE_PATH } from "@/lib/oauth-callback-provider"

const BINDING_COOKIE_MAX_AGE_SECONDS = 60 * 60

/** One cookie per session, so two connects started in one browser never overwrite each other. */
export const connectSessionBindingCookieName = (sessionId: string): string =>
  `cbx_cs_${sessionId}`

/**
 * Pins a browser-bound `ConnectSession` to the browser that started it: the
 * callback only completes when this cookie comes back
 * (`ConnectSessionService.browserMayComplete`). Host-only (the white-label
 * relay hands the callback back to `originHost` first) and `Lax`, since the
 * provider returns on a top-level GET. Not deleted on success, so a reload or
 * a double callback still finds it. Call it from a route handler or server
 * action, never from the oRPC router graph (invariant 25). A `null` secret (an
 * unbound session) or session sets nothing.
 */
export const setConnectSessionBindingCookie = async (
  session: { id: string } | null,
  secret: string | null,
): Promise<void> => {
  if (!(session && secret)) {
    return
  }
  // `Secure` everywhere but plain-http local dev, where the browser would drop it.
  const isHttps = (await getOriginFromHeader()).startsWith("https:")
  ;(await cookies()).set(connectSessionBindingCookieName(session.id), secret, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: OAUTH_NONCE_COOKIE_PATH,
    maxAge: BINDING_COOKIE_MAX_AGE_SECONDS,
  })
}

export const readConnectSessionBindingSecret = async (
  sessionId: string,
): Promise<string | undefined> =>
  (await cookies()).get(connectSessionBindingCookieName(sessionId))?.value
