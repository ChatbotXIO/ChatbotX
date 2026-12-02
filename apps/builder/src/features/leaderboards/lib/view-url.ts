import { buildShortLinkUrl } from "@/lib/short-link"

/**
 * The public leaderboard link the builder's "Copy link" shows and the public
 * API returns, so the two cannot drift: the short `<short origin>/lb/<code>`.
 * `code` is either an issued short code or, by default, the
 * `{{leaderboard_code:<id>}}` variable a flow fills per contact. Links already
 * sent as `/leaderboards?…&token={{leaderboard_view_token}}` keep working.
 */
export const buildLeaderboardViewUrl = (
  leaderboardId: string,
  code?: string,
): string => buildShortLinkUrl("leaderboard", leaderboardId, code)
