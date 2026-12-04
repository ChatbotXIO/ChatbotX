import { env } from "@/env"
import { getBrokerOrigin } from "@/lib/oauth-broker"

export type ShortLinkKind =
  | "leaderboard"
  | "minigame"
  | "miniApp"
  | "appointment"
  | "shop"

/**
 * The short path and fill variable of each tool's personal link. Mirrors
 * `SHORT_LINK_KINDS` in `@chatbotx.io/business/short-link` (kept apart so
 * client components can build links without the business package); a test
 * pins the two together.
 */
export const SHORT_LINK_ROUTES = {
  leaderboard: { path: "lb", variablePrefix: "leaderboard_code:" },
  minigame: { path: "mg", variablePrefix: "minigame_code:" },
  miniApp: { path: "ma", variablePrefix: "mini_app_code:" },
  appointment: { path: "ap", variablePrefix: "appointment_code:" },
  shop: { path: "sp", variablePrefix: "shop_code:" },
} as const satisfies Record<
  ShortLinkKind,
  { path: string; variablePrefix: string }
>

/** The short domain (`NEXT_PUBLIC_SHORT_LINK_URL`), else the broker origin. */
export function getShortLinkOrigin(): string {
  return env.NEXT_PUBLIC_SHORT_LINK_URL
    ? new URL(env.NEXT_PUBLIC_SHORT_LINK_URL).origin
    : getBrokerOrigin()
}

/** `{{<kind>_code:<id>}}`, filled per contact when a flow sends the link. */
export const shortLinkVariable = (kind: ShortLinkKind, id: string): string =>
  `{{${SHORT_LINK_ROUTES[kind].variablePrefix}${id}}}`

/**
 * The short personal link to a tool, `<short origin>/<path>/<code>`. `code` is
 * an issued code or, by default, the variable a flow fills per contact.
 */
export const buildShortLinkUrl = (
  kind: ShortLinkKind,
  id: string,
  code: string = shortLinkVariable(kind, id),
): string => `${getShortLinkOrigin()}/${SHORT_LINK_ROUTES[kind].path}/${code}`
