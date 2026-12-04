import "server-only"
import { buildWebshopUrl, resolveWorkspaceAppUrl } from "@chatbotx.io/business"
import { resolveShortLinkCode } from "@chatbotx.io/business/short-link"
import { NextResponse } from "next/server"
import { getBrokerOrigin } from "@/lib/oauth-broker"
import { SHORT_LINK_ROUTES, type ShortLinkKind } from "@/lib/short-link"

const TOOL_ID_PATTERN = /^\d{1,19}$/

/** What a short link opens: the tool (when known), the contact's token, and where it is served. */
type ShortLinkDestination = {
  id: string | null
  token: string | null
  /** The workspace's own app URL (white-label aware) for a live code, else the broker origin. */
  origin: string
}

/**
 * The shop page a `/sp/<code>/<page…>?<filters>` link opens: the extra path
 * names the page (`cart`, `categories`, `products/<id>`), the query its filters.
 * An unknown page opens the shop's front page.
 */
export type ShopLinkOptions = {
  page?: readonly string[]
  searchParams?: URLSearchParams
}

/** The tool's own public page, with the contact's token when there is one. */
const buildToolPageUrl = (
  kind: Exclude<ShortLinkKind, "shop">,
  { id, token, origin }: ShortLinkDestination,
): URL => {
  const url = new URL(origin)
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
    // The booking picker reads everything from its token; without one it
    // shows its own "invalid link" page.
    case "appointment":
      url.pathname = "/booking/picker"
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

/** `cart`, `categories`, `products/<id>`, or the front page for anything else. */
const shopPageTarget = (
  page: readonly string[],
): { page?: "cart" | "categories"; productId?: string } => {
  const [first, second] = page
  if (page.length === 1 && (first === "cart" || first === "categories")) {
    return { page: first }
  }
  if (
    page.length === 2 &&
    first === "products" &&
    second &&
    TOOL_ID_PATTERN.test(second)
  ) {
    return { productId: second }
  }
  return {}
}

/** The shop page and filters a link names, as `buildWebshopUrl` takes them. */
const shopTarget = ({ page = [], searchParams }: ShopLinkOptions) => {
  const pageTarget = shopPageTarget(page)
  const productIds = searchParams
    ?.get("products")
    ?.split(",")
    .filter((id) => TOOL_ID_PATTERN.test(id))
  return {
    ...pageTarget,
    vendorId: searchParams?.get("vendor") ?? null,
    categoryId: searchParams?.get("category") ?? null,
    keyword: searchParams?.get("q") ?? null,
    productIds: productIds?.length ? productIds : null,
  }
}

/**
 * The shop of the workspace a link names. A link without a live token still
 * opens it, as an unsigned shop link does (the shop shows its own "invalid
 * link" page); a preview token is never minted here, which would open any
 * workspace's shop to anyone. An unknown code lands on `/shop`.
 */
const buildShopPageUrl = (
  { id, token, origin }: ShortLinkDestination,
  options: ShopLinkOptions,
): URL => {
  if (!id) {
    return new URL("/shop", origin)
  }
  return new URL(
    buildWebshopUrl({
      ...shopTarget(options),
      appUrl: origin,
      workspaceId: id,
      token: token ? encodeURIComponent(token) : "",
    }),
  )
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
 * The tool and token a code stands for. A bare tool id (a contact without a
 * channel) or the unfilled `{{<kind>_code:<id>}}` variable opens the tool
 * anonymously; an unknown code opens the tool page without an id.
 */
const resolveDestination = async (
  kind: ShortLinkKind,
  rawCode: string,
): Promise<ShortLinkDestination> => {
  const anonymous = (id: string | null): ShortLinkDestination => ({
    id,
    token: null,
    origin: getBrokerOrigin(),
  })
  const code = safeDecode(rawCode).trim()
  if (TOOL_ID_PATTERN.test(code)) {
    return anonymous(code)
  }
  const unfilled = new RegExp(
    `^\\{\\{\\s*${SHORT_LINK_ROUTES[kind].variablePrefix}\\s*(\\d{1,19})\\s*\\}\\}$`,
  ).exec(code)
  if (unfilled?.[1]) {
    return anonymous(unfilled[1])
  }
  const resolved = await resolveShortLinkCode({ kind, code })
  if (!resolved) {
    return anonymous(null)
  }
  // Leaderboards, minigames and Mini Apps have always been served on the
  // broker origin; a shop or booking page opens on the workspace's own domain,
  // as its full link does.
  const origin =
    kind === "shop" || kind === "appointment"
      ? await resolveWorkspaceAppUrl({ workspaceId: resolved.workspaceId })
      : getBrokerOrigin()
  return { id: resolved.target.id, token: resolved.token, origin }
}

/**
 * Serves `/<path>/<code>`: redirects to the tool's public page with a token
 * minted from the code. A shop link (`/sp/<code>/<page…>?<filters>`) also
 * carries the shop page and filters, passed on as they are.
 */
export async function redirectShortLink(
  kind: ShortLinkKind,
  rawCode: string,
  shopOptions: ShopLinkOptions = {},
): Promise<NextResponse> {
  const destination = await resolveDestination(kind, rawCode)
  return redirectTo(
    kind === "shop"
      ? buildShopPageUrl(destination, shopOptions)
      : buildToolPageUrl(kind, destination),
  )
}
