import { getBrokerOrigin } from "@/lib/oauth-broker"

/**
 * Variable the flow engine fills with the contact's short-link code (see
 * `@chatbotx.io/business/leaderboard/view-link`). Kept as a literal here so
 * this module stays importable without the business package.
 */
export const leaderboardCodeVariable = (leaderboardId: string): string =>
  `{{leaderboard_code:${leaderboardId}}}`

/**
 * The public leaderboard link the builder's "Copy link" shows and the public
 * API returns, so the two cannot drift: `<origin>/lb/<code>`. `code` is either
 * an issued short code or, by default, the `{{leaderboard_code:<id>}}`
 * variable a flow fills per contact.
 */
export const buildLeaderboardViewUrl = (
  leaderboardId: string,
  code: string = leaderboardCodeVariable(leaderboardId),
): string => `${getBrokerOrigin()}/lb/${code}`
