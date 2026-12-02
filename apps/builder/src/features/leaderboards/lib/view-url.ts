import { getBrokerOrigin } from "@/lib/oauth-broker"
import { buildShortLinkUrl } from "@/lib/short-link"

/** Variable the flow engine fills with the contact's signed view token. */
const LEADERBOARD_VIEW_TOKEN_VARIABLE = "{{leaderboard_view_token}}"

/**
 * The short public leaderboard link the builder's "Copy short link" shows and
 * the public API returns as `viewUrl`: `<short origin>/lb/<code>`. `code` is
 * either an issued short code or, by default, the `{{leaderboard_code:<id>}}`
 * variable a flow fills per contact.
 */
export const buildLeaderboardViewUrl = (
  leaderboardId: string,
  code?: string,
): string => buildShortLinkUrl("leaderboard", leaderboardId, code)

/**
 * The full link (`fullViewUrl`, "Copy full link"):
 * `/leaderboards?leaderboardId=<id>&token=<token>`, where `token` is the
 * `{{leaderboard_view_token}}` variable or an already-signed token. For
 * places that need the token itself in the URL; links already sent in this
 * form keep working.
 */
export const buildLeaderboardFullViewUrl = (
  leaderboardId: string,
  token: string = LEADERBOARD_VIEW_TOKEN_VARIABLE,
): string =>
  `${getBrokerOrigin()}/leaderboards?leaderboardId=${leaderboardId}&token=${token}`
