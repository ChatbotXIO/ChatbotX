import { getBrokerOrigin } from "@/lib/oauth-broker"
import { buildShortLinkUrl } from "@/lib/short-link"

/**
 * The short public link of a Mini App (`<short origin>/ma/<code>`), shared by
 * the table's "Copy link", the editor and the public API.
 * `{{mini_app_code:<id>}}` is filled per contact when a flow sends it; the
 * link then redirects to the Mini App with a signed token naming the contact,
 * which is how a submission is attributed. Opened without it, the Mini App
 * still works anonymously.
 */
export const buildMiniAppShortUrl = (miniAppId: string): string =>
  buildShortLinkUrl("miniApp", miniAppId)

/**
 * The full token link (`fullPublicUrl`, "Full link"),
 * `/mini-apps?id=<id>&token={{mini_app_token}}`. Needed by Messenger templates,
 * whose URL button can only vary a trailing suffix — the token — and links
 * already sent in this form keep working.
 */
export const buildMiniAppPublicUrl = (miniAppId: string): string =>
  `${getBrokerOrigin()}/mini-apps?id=${miniAppId}&token={{mini_app_token}}`
