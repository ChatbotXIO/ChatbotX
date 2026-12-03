# Short personal tool links

A flow sends a contact a personal link to a leaderboard, a minigame or a Mini
App. Each tool's own link carries a signed token (hundreds of characters), and
contacts were wary of tapping such a link. The short form keeps the token out
of the message.

| Tool | Copied / sent link | Redirects to |
|------|--------------------|--------------|
| Leaderboard | `<short>/lb/{{leaderboard_code:<id>}}` | `/leaderboards?leaderboardId=<id>&token=…` |
| Minigame | `<short>/mg/{{minigame_code:<id>}}` | `/minigames?minigameId=<id>&token=…` |
| Mini App | `<short>/ma/{{mini_app_code:<id>}}` | `/mini-apps?id=<id>&token=…` |

`<short>` is `NEXT_PUBLIC_SHORT_LINK_URL` (production: `https://cbx.to`, a
domain pointed at the builder), else the broker origin. The redirect target is
always the broker origin, so the tool pages behave exactly as before.

## Short and full links in the builder and API

Every place that offers a tool's public link offers both forms, each with its
own copy action. This covers the edit page's public URL section (`PublicUrlSection`
with `fullUrl`), the leaderboard row menu ("Copy short link" / "Copy full link") and
the Mini Apps table menu. The public API returns both as well:

| Tool | Short | Full |
|------|-------|------|
| Leaderboard | `viewUrl`, `getViewLink.url` | `fullViewUrl`, `getViewLink.fullUrl` (signed for `contactId` when given) |
| Minigame | `playUrl` | `fullPlayUrl` |
| Mini App | `publicUrl` | `fullPublicUrl` |

Use the full link where the token itself must end the URL, such as a Messenger
template URL button.

## How it works

- The variable is filled when the message is sent
  (`packages/variables/src/contact-variable.ts` → `resolveShortLinkVariable` in
  `@chatbotx.io/business/short-link`) with a 10-character base62 code stored in
  `ShortLink`.
- One row per (leaderboard | minigame, contact inbox) and per (Mini App,
  contact). Every send reuses the code and restarts its lifetime, which is the
  tool token's own: leaderboard 30 days, minigame 24 hours, Mini App 7 days.
- `/<path>/<code>` (`apps/builder/src/lib/short-link-redirect.ts`) mints the
  tool's signed token at click time and answers a `302` with `no-store`. The
  contact is read from the contact inbox then, so a link sent before a contact
  merge follows the surviving contact.
- Fallbacks: no channel identity at send time (leaderboard, minigame) fills the
  tool id; `/<path>/<id>`, an unfilled variable, an expired code or a vanished
  channel open the tool without a token; an unknown code lands on the tool page
  without an id, which shows its own "not found".
- Old links (`/leaderboards?…&token={{leaderboard_view_token}}`,
  `/minigames?…&token={{minigame_play_token}}`,
  `/mini-apps?…&token={{mini_app_token}}`) keep working; flows that hold them
  are not rewritten.
- Messenger template URL buttons keep the old Mini App / Minigame form: Meta
  only varies a trailing suffix, which must be the token itself.

## Lifecycle

- Exactly one of `leaderboardId`, `minigameId`, `miniAppId` is set (check
  constraint); each cascades with its tool, contact inbox, contact and
  workspace.
- Workspace purge drains `ShortLink` (`HEAVY_WORKSPACE_TABLES`); template
  uninstall drains it with each tool (`OWN_CHILD_TABLES` + the tool's handler).
- Template install rewrites `{{<kind>_code:<id>}}` to the copied tool
  (`RESOURCE_LINK_PATTERNS`); these tokens are never read as custom fields.

## Adding a tool

Add the kind to `ShortLinkKind` and the table (new nullable FK + partial unique
index + check constraint), to `SHORT_LINK_KINDS` (business) and
`SHORT_LINK_ROUTES` (builder; a test pins them together), a route under
`apps/builder/src/app/<path>/[code]`, its prefix in `public-routes.ts`, a
`RESOURCE_LINK_PATTERNS` entry, `SHORT_LINK_PREFIXES` in
`manifest-references.ts`, and the uninstall drain.
