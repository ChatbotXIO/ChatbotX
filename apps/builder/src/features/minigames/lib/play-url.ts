import { getBrokerOrigin } from "@/lib/oauth-broker"
import { buildShortLinkUrl } from "@/lib/short-link"

/**
 * The short public play link the edit page's "Short link" shows and the
 * public API returns as `playUrl`: `<short origin>/mg/<code>`.
 * `{{minigame_code:<id>}}` is filled per contact when a flow sends it; the
 * link then redirects to the full link with a signed token, which is what
 * lets the play page attribute the spin.
 */
export const buildMinigamePlayUrl = (minigameId: string): string =>
  buildShortLinkUrl("minigame", minigameId)

/**
 * The full play link (`fullPlayUrl`, "Full link"):
 * `/minigames?minigameId=<id>&token={{minigame_play_token}}`. Needed where the
 * token must end the URL (a Messenger template URL button); links already sent
 * in this form keep working.
 */
export const buildMinigameFullPlayUrl = (minigameId: string): string =>
  `${getBrokerOrigin()}/minigames?minigameId=${minigameId}&token={{minigame_play_token}}`
