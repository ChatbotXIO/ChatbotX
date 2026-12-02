import { buildShortLinkUrl } from "@/lib/short-link"

/**
 * The public play link the edit page's "Copy URL" shows and the public API
 * returns, so the two cannot drift: the short `<short origin>/mg/<code>`.
 * `{{minigame_code:<id>}}` is filled per contact when a flow sends it; the
 * link then redirects to `/minigames?minigameId=<id>&token=<signed token>`,
 * which is what lets the play page attribute the spin. Links already sent in
 * the older `/minigames?…&token={{minigame_play_token}}` form keep working.
 */
export const buildMinigamePlayUrl = (minigameId: string): string =>
  buildShortLinkUrl("minigame", minigameId)
