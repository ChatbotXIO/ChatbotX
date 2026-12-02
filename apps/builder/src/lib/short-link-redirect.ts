import "server-only"
import { resolveShortLinkCode } from "@chatbotx.io/business/short-link"
import { NextResponse } from "next/server"
import { getBrokerOrigin } from "@/lib/oauth-broker"
import { SHORT_LINK_ROUTES, type ShortLinkKind } from "@/lib/short-link"

const TOOL_ID_PATTERN = /^\d{1,19}$/

/** The tool's own public page, with the contact's token when there is one. */
const buildToolPageUrl = (
  kind: ShortLinkKind,
  id: string | null,
  token: string | null,
): URL => {
  const url = new URL(getBrokerOrigin())
  switch (kind) {
    case "leaderboard":
      url.pathname = "/leaderboards"
      if (id) {
        url.searchParams.set("leaderboardId", id)
      }
      break
    case "minigame":
      url.pathname = "/minigames"
      if (id) {
        url.searchParams.set("minigameId", id)
      }
      break
    case "miniApp":
      url.pathname = "/mini-apps"
      if (id) {
        url.searchParams.set("id", id)
      }
      break
    default: {
      const exhaustive: never = kind
      throw new Error(`Unhandled short link kind: ${String(exhaustive)}`)
    }
  }
  if (token) {
    url.searchParams.set("token", token)
  }
  return url
}

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const redirectTo = (url: URL): NextResponse => {
  const response = NextResponse.redirect(url, 302)
  // The target carries a token minted for this click; never cache it.
  response.headers.set("Cache-Control", "no-store")
  return response
}

/**
 * Serves `/<path>/<code>`: redirects to the tool's public page with a token
 * minted from the code. A bare tool id (a contact without a channel) or the
 * unfilled `{{<kind>_code:<id>}}` variable opens the page anonymously; an
 * unknown code lands on the page without an id, which shows its own
 * "not found".
 */
export async function redirectShortLink(
  kind: ShortLinkKind,
  rawCode: string,
): Promise<NextResponse> {
  const code = safeDecode(rawCode).trim()
  if (TOOL_ID_PATTERN.test(code)) {
    return redirectTo(buildToolPageUrl(kind, code, null))
  }
  const unfilled = new RegExp(
    `^\\{\\{\\s*${SHORT_LINK_ROUTES[kind].variablePrefix}\\s*(\\d{1,19})\\s*\\}\\}$`,
  ).exec(code)
  if (unfilled?.[1]) {
    return redirectTo(buildToolPageUrl(kind, unfilled[1], null))
  }
  const resolved = await resolveShortLinkCode({ kind, code })
  return redirectTo(
    resolved
      ? buildToolPageUrl(kind, resolved.target.id, resolved.token)
      : buildToolPageUrl(kind, null, null),
  )
}
