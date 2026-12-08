# Short personal tool links

A flow sends a contact a personal link to a leaderboard, a minigame, a Mini
App, an appointment calendar's booking picker or the web shop. Each tool's own link carries a signed token (hundreds of characters), and
contacts were wary of tapping such a link. The short form keeps the token out
of the message.

| Tool | Copied / sent link | Redirects to |
|------|--------------------|--------------|
| Leaderboard | `<short>/lb/{{leaderboard_code:<id>}}` | `/leaderboards?leaderboardId=<id>&token=…` |
| Minigame | `<short>/mg/{{minigame_code:<id>}}` | `/minigames?minigameId=<id>&token=…` |
| Mini App | `<short>/ma/{{mini_app_code:<id>}}` | `/mini-apps?id=<id>&token=…` |
| Appointment | `<short>/ap/{{appointment_code:<calendarId>}}` | `<app>/booking/picker?token=…` |
| Web shop | `<short>/sp/{{shop_code:<workspaceId>}}[/cart \| /categories \| /products/<id>][?vendor=…&category=…]` | `<app>/shop/<workspaceId>[/<page>]?token=…[&vendor=…&category=…]` |

`<short>` is `NEXT_PUBLIC_SHORT_LINK_URL` (production: `https://cbx.to`, a
domain pointed at the builder), else the broker origin. A leaderboard,
minigame or Mini App link redirects to the broker origin, so those pages behave
exactly as before; a booking or shop link with a live code redirects to the
workspace's own app URL (white-label aware), as its full link does.

## Short and full links in the builder and API

Every place that offers a tool's public link offers both forms, each with its
own copy action. This covers the edit page's public URL section (`PublicUrlSection`
with `fullUrl`), the leaderboard row menu ("Copy short link" / "Copy full link") and
the Mini Apps table menu, the Ecommerce shop link dialog, the product /
vendor / category row menus and the appointment calendars table. A calendar's
full link is `<app>/booking/picker?token={{appointment_token:<id>}}`: the
variable is a booking token signed per contact at send time (same rules as
the short link below; "" when it cannot be signed). `/booking/<slug>` is not a
booking page yet. The public API returns both as well:

| Tool | Short | Full |
|------|-------|------|
| Leaderboard | `viewUrl`, `getViewLink.url` | `fullViewUrl`, `getViewLink.fullUrl` (signed for `contactId` when given) |
| Minigame | `playUrl` | `fullPlayUrl` |
| Mini App | `publicUrl` | `fullPublicUrl` |
| Appointment | `appointmentCalendars.list/get` `shortUrl` | `fullUrl` |
| Web shop | `webshop.getLink` `shortButtonUrl` | `buttonUrl` |

Use the full link where the token itself must end the URL, such as a Messenger
template URL button.

## How it works

- The variable is filled when the message is sent
  (`packages/variables/src/contact-variable.ts` → `resolveShortLinkVariable` in
  `@chatbotx.io/business/short-link`) with a 10-character base62 code stored in
  `ShortLink`.
- One row per (leaderboard | minigame | calendar, contact inbox) and per
  (Mini App | shop, contact); a shop row keeps the channel of its latest send,
  where order messages go. Every send reuses the code and restarts its
  lifetime, which is the tool token's own: leaderboard 30 days, minigame 24
  hours, Mini App 7 days, booking 24 hours, shop 7 days.
- `{{shop_code:<id>}}` always issues a link to the sending workspace's shop;
  the id only lets an unfilled link open the right shop (template install
  rewrites it to the target workspace).
- A booking link signs an inbox-style booking token (`source: "inbox"`,
  `mode: "book"`) for the contact's direct conversation at click time. No
  conversation, an inactive or deleted calendar, or no channel at send time
  opens the picker without a token, which shows its "invalid link" page.
- A shop link never mints a preview token: without a live code it opens the
  shop with an empty token (the shop's "invalid link" page), so `/sp/<id>`
  cannot open any workspace's shop to anyone.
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

- Exactly one of `leaderboardId`, `minigameId`, `miniAppId`,
  `appointmentCalendarId`, `shopWorkspaceId` is set (check constraint); each
  cascades with its tool, contact inbox, contact and workspace. Calendars are
  soft-deleted, so their links stay until the workspace goes and open nothing.
- Workspace purge drains `ShortLink` (`HEAVY_WORKSPACE_TABLES`); template
  uninstall drains it with each tool (`OWN_CHILD_TABLES` + the tool's handler).
- Template install rewrites `{{<kind>_code:<id>}}` (and
  `{{appointment_token:<id>}}`) to the copied tool
  (`RESOURCE_LINK_PATTERNS`); these tokens are never read as custom fields.

## Adding a tool

Add the kind to `ShortLinkKind` and the table (new nullable FK + partial unique
index + check constraint), to `SHORT_LINK_KINDS` (business) and
`SHORT_LINK_ROUTES` (builder; a test pins them together), a route under
`apps/builder/src/app/<path>/[code]`, its prefix in `public-routes.ts`, a
`RESOURCE_LINK_PATTERNS` entry, `SHORT_LINK_PREFIXES` in
`manifest-references.ts`, and the uninstall drain.
