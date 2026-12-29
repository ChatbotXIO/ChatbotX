import "server-only"
import { CONNECT_LINK_COOKIE_MAX_AGE_SECONDS } from "@chatbotx.io/database/partials"
import { cookies } from "next/headers"
import { getOriginFromHeader } from "@/lib/domain"

const COOKIE_NAME = "cbx_connect_link"
const COOKIE_PATH = "/connect-link"

/**
 * Binds the OAuth round trip to the browser that started it. The value is
 * `"<linkId>.<nonce>"` — never the link token. The callback
 * returns on a top-level GET, so a Lax cookie reaches the continue page while
 * a session id alone (an identifier, not a capability) never authorizes the
 * account picker.
 */
export const setConnectLinkCookie = async (value: string): Promise<void> => {
  const store = await cookies()
  // `Secure` everywhere but plain-http local dev, where the browser would drop it.
  const isHttps = (await getOriginFromHeader()).startsWith("https:")
  store.set(COOKIE_NAME, value, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: COOKIE_PATH,
    maxAge: CONNECT_LINK_COOKIE_MAX_AGE_SECONDS,
  })
}

export const readConnectLinkCookie = async (): Promise<string | undefined> =>
  (await cookies()).get(COOKIE_NAME)?.value
