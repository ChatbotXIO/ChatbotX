# Connect links, account API tokens and the workspaces API

Agency onboarding: an agency owns billing and keeps one private workspace per
client. It creates the workspace by API, mints a shareable link, and the client
authorizes their Instagram / TikTok / … account without a ChatbotX login. The
account lands in that workspace. The client gets no session, membership or
inbox access.

Source issue: [#1220](https://github.com/ChatbotXIO/ChatbotX/issues/1220).

## The three pieces

| Piece | What it is | Where |
|---|---|---|
| Account API token `cbx_acc_…` | One credential spanning every workspace the user **owns** | `AccountApiToken`, `packages/business/src/account-api-token`, `apps/builder/src/lib/account-token` |
| Workspaces API | `POST/GET /v1/workspaces`, `GET/PUT/DELETE /v1/workspaces/{id}` | `features/workspaces/api/account-public.ts` |
| Connect link | A durable, login-free invitation to authorize **one provider and one external account** | `ConnectLink`, `packages/business/src/connect-link`, `features/connect-links`, `app/connect-link` |

## Account API tokens

Created in **Account settings → API tokens for all workspaces**. Plaintext is
shown once; only the SHA-256 digest is stored. Max 10 per user. All of a user's
tokens are deleted in the account-deletion transaction, and so is every
still-live connect link the user issued (by a token, or directly): deleting an
account also revokes its links. Deleting a single account token or workspace API
token likewise revokes the links it issued, in the same transaction. Revoking an
MCP OAuth grant (credential `oauth:<clientId>:<userId>`, built by
`oauthCredentialId`) revokes the links it issued the same way, and removing a
member from a workspace, or taking away their owner/`superAdmin` role there,
revokes the links that user issued in that workspace.

`scopes` is an explicit allow-list (never `NULL`, so a scope added later never
widens a token):

| Scope | Allows |
|---|---|
| `workspaces:provision` | create / list / get owned workspaces |
| `connect_links` | issue and manage connect links; read connections, providers, sessions |
| `workspaces:rename` | `PUT /v1/workspaces/{id}` |
| `workspaces:delete` | `DELETE /v1/workspaces/{id}` (schedules deletion) |
| `workspace_data` | everything else inside an owned workspace, bounded by `permission` |

Default for agency onboarding: `workspaces:provision` + `connect_links`.
The token row is cached for at most 30 s, so revoking one takes effect within
that window. Tokens do not expire on their own (`expiresAt` exists but the UI
does not set it yet).

Two ways to use one:

- **Account level** (`/v1/workspaces*`): the token alone. Security scheme
  `accountApiToken` in the OpenAPI spec. Auth stack `accountTokenAPIForScope`.
- **Inside a workspace**: send `x-workspace-id`. `workspaceTokenAuthMidddleware`
  has an account branch (prefix check before any hash lookup) that requires
  the workspace to be **owned** by the token's user and visible on the request
  host's tenant, then builds a synthetic `RequestApiToken` with id
  `account:<tokenId>`. That id is never stored in a workspace-token FK;
  idempotency keys are scoped to `account:<tokenId>:ws:<workspaceId>`, and the
  audit source is `account-token:<tokenId>` attributed to the real user.
  Without `workspace_data`, only `/v1/connect-links*` plus read-only
  connection/provider/session/token routes are reachable.

`GET /v1/token` reports `credentialType: "account_token"` and `accountScopes`.

## Workspaces API

- `POST /v1/workspaces` → `workspaceService.create` with the request host's
  tenant (`hostTenantId`) and `consumeInstallIntent: false`. Send an
  `Idempotency-Key`; **store the returned `id` against your own client id** —
  there is no lookup by external reference. Errors: `workspaceLimitReached`,
  `trialExpired`, `macLimitReached`.
- `GET /v1/workspaces` lists owned workspaces only, keyset-paged by id
  (`cursor` / `nextCursor`), restricted to the host's tenant.
- A workspace that is not owned, or is hidden on this host, is `404` — the same
  answer as a missing one.
- Capacity reuses `UserQuota.workspacesLimit` and reseller pooling. API-created
  workspaces are indistinguishable from click-created ones.

## Connect links

### Lifecycle

`POST /v1/connect-links` (`provider`, optional `reconnectConnectionId`,
`expiresInDays` 1–30 default 7, optional `callbackUrl`). The response carries
`url` and, with a callback, `callbackSecret` — **both once**. They are redacted
from the idempotency store: replaying a request with the same `Idempotency-Key`
returns the link with `url: null` and `callbackSecret: null`, so revoke and
re-issue if the URL was lost.

Status (`connectLinks.get`): `pending` → `in_progress` → `connected`, or
`expired` / `revoked`. The status is read in the order revoked → connected →
expired, but only a live, unexpired link can be revoked or consumed, so a link
never carries two terminal marks: an expired link stays `expired` (its expiry
callback is still owed). `connected`
carries `connectionId`, `inboxId`, `externalAccountId`.

Issuing needs the same permission as connecting a channel (workspace token with
`channels`/`integrations`, or an account token with `connect_links`), the
provider to be a session-OAuth provider, tenant channel visibility, a
configured platform credential, and — for a reconnect — a connection of that
provider in this workspace. Settings → Channels no longer issues these
single-provider links (the old provider dropdown is gone); the API, its legacy
hosted links and `issueConnectLink` stay unchanged.

### Standing multi-channel links (`connectLinkBundles.*`)

A standing link (`ConnectLinkBundle`, `packages/business/src/connect-link-bundle`)
offers several channels at once and never connects anything itself: every
Connect click on its hosted page mints a single-use `ConnectLink` child. Many
links per workspace; Settings → Channels → **Connect link** lists them. The
public API is built before the dialog (invariant 23) and has **no callbacks in
v1**: poll `get` / `listAccounts`.

**Settings dialog** (`features/connect-links/components/connect-link-dialog.tsx`,
always offered, even when no channel is connectable). It is a client of the
private router `connectLinkBundlesAPI` (`api/bundle-private.ts`,
`/workspaces/{workspaceId}/connect-link-bundles`, super admin only), whose
procedures call the same `connectLinkBundleService` methods as the public ones.
Two views:

- **List**: keyset-paged ("Load more"), active links first. Each row: name,
  channels, "Last opened" (relative; "Never"), connected-account count and
  status. Active rows have Copy (reads the URL when pressed, the list never
  holds it), Edit, "New link" and "Turn off" (both confirm first); expired and
  turned-off rows are read-only. Empty: a short explanation and "Create link".
- **Detail**: name (saved when the field is left; emptied = put back), URL + Copy,
  "Last opened", validity, and the channel checkboxes. "Create link" makes a link
  with every channel that is connectable now ticked (default name; it never expires, it lives until turned off. The API default of 7 days is unchanged).
  Each tick saves at once with `expectedRevision`; the boxes stay disabled until
  the new revision is read back, the last ticked channel cannot be unticked, a
  channel the workspace no longer offers is marked with the reason and can only
  be unticked. A stale revision reloads the link and says it changed elsewhere;
  every error code maps to an i18n sentence (`use-connect-link-feedback.ts`),
  never the server's English text.

| Procedure | Route | Notes |
|---|---|---|
| `create` | `POST /v1/connect-link-bundles` | `name?` (trimmed, ≤ 80, default `Link <date>`), `providers?` (omitted = every channel this workspace can connect by link: `lib/connectable-link-providers.ts` = session OAuth, visible to the tenant, and a platform credential configured for the owner (a cached, non-decrypting existence check that throws on infrastructure errors, so a DB outage is a 5xx and never drops a channel), the same checks `assertConnectLinkProvider` makes; none connectable = 409 `connectLinkNoChannelAvailable`, a token allowed none of them = 403), `expiresInDays?` (omitted = 7, 1–30, `null` = until turned off). Returns `url`; `get` re-reads it while the link is active (full-access tokens). At most 100 **active** links per workspace (turned-off and expired ones do not count): 409 `connectLinkBundleLimitReached` (not 429: waiting never frees a slot, turn one off), checked under a per-workspace advisory transaction lock. |
| `list` | `GET /v1/connect-link-bundles` | Keyset (`cursor`/`nextCursor`), active first then newest; optional `status`. Never returns a URL. Mixed-scope tokens: only links whose channels are **all** authorized, filtered in SQL before the page is cut. |
| `get` | `GET /v1/connect-link-bundles/{id}` | `status` (`active`/`expired`/`turned_off`), `connectedAccountCount` (accounts whose `Connection` is still live), `lastOpenedAt`, `unavailableProviders` (on the link but no longer offered), `revision`, `url`. |
| `listAccounts` | `GET /v1/connect-link-bundles/{id}/accounts` | Keyset on the numeric account id; live connection name. |
| `update` | `PUT /v1/connect-link-bundles/{id}` | `name?`, `providers?` (the full list), `expectedRevision`. A PUT because the house rule wants a required body field on PUT; omitted fields are kept, not wiped. Unticking a channel cancels its in-flight attempts. |
| `rotate` | `POST /v1/connect-link-bundles/{id}/rotate` | "New link": new `url` on the same row, `expectedRevision`. |
| `revoke` | `DELETE /v1/connect-link-bundles/{id}` | "Turn off", irreversible, idempotent. Returns the link. |

Rules:

- The token must be authorized for **every** channel of a link (`channels` /
  `integrations` scope per provider, same as `connectLinks.*`); otherwise
  `get`/`update`/`rotate`/`revoke`/`listAccounts` answer 403. Adding a channel in
  `update` also needs it. Reachable by an account token with `connect_links`
  (`/v1/connect-link-bundles` is in `CONNECT_LINK_PATH_PREFIXES`).
- `url` is a credential. `create` and `rotate` return it; `get` returns it only to
  a **full-access** token and only while the link is `active` (it is cleared when
  the link is turned off or expires); read-only tokens always get `null`. Those
  three responses carry `Cache-Control: no-store`.
- Idempotency: the replay of `connectLinkBundles.create` / `rotate` returns
  `url: null` (`redactOneTimeSecret` is route-aware); read it again with `get`.
- Errors: 404 not in this workspace; 403 channel scope; 409
  `connectLinkBundleStale` (old `expectedRevision`); 410 `connectLinkUnavailable`
  (editing or re-keying a link that is turned off or expired, or turning off an
  expired one: both are read-only); 422 `connectLinkProviderNotConnectable` (a channel to add is not connectable by link right now; the message names it) and 422 validation (empty `providers`, name > 80, bad
  `expiresInDays`, bad `cursor`, no change requested). 409
  `connectLinkBundleProviderUnavailable` and 429 `connectLinkBundleBusy` are
  raised by the hosted page's Connect click, not by these procedures.
- A mutation reads the link first to authorize it, then writes; `update` and
  `rotate` are guarded by `expectedRevision`, `revoke` (no revision) is not.

### The hosted page of a standing link

Same route as a one-off link, told apart by the token prefix: `cbx_clb_` (standing)
versus `cbx_cl_` (one-off); a legacy link never takes this path.

- **Cards.** One card per channel the link offers **and** that is connectable now
  (`resolveConnectableLinkProviders`). A card with live connected accounts shows
  "Connected", their names masked on the server (`maskDisplayName`: first two and
  last grapheme, cut with `Intl.Segmenter`, so emoji and CJK are never split) and
  "Add another". Turned-off and expired links show the terminal pages.
- **Connect.** `startConnectLinkBundleAttemptAction`: IP limit, then per-link limit
  (keyed by a digest of the token), both before any lookup; then
  `connectLinkBundleService.createAttempt` and the same `startSessionForLink` the
  one-off flow uses (workspace deletion, trial and blocked-owner checks live there).
  Each card carries an attempt token minted at render, so a double click is one
  child. If the session cannot start, only the request that **created** the child
  releases it, with the child's own token (`releaseAttempt` checks it).
- **Return.** The single `cbx_connect_link` cookie is kept. The provider returns to
  `/connect-link/continue?link=<child id>`; a tab whose id is not the cookie's
  attempt, or whose attempt was revoked or expired (an untick, "New link"), shows
  "Start again". A connected attempt goes back to the link's page. The link's
  address is derived from the cookie's attempt, never from the id in the URL.
- **Outcomes** come back as `?error=` on the link's page: `busy` (cap of 10 occupied
  slots: an attempt holds one while its session is in flight and unexpired, or for
  2 minutes while it has no session; a visitor who left frees the slot when the
  session expires. An attempt has one session: once it ended, a replay is
  `startAgain`, and an attempt older than the 2 minutes can no longer be bound), `providerUnavailable` (channel unticked), `rateLimited`, `startAgain`,
  `unavailable`, `startFailed`.
- **"Last opened".** After hydration the page POSTs `{ token }` to
  `/connect-link/opened` (body, never the URL): IP and per-link limits first, then
  `recordOpened` (one write per link per minute; `revision`/`updatedAt` untouched).
  204 on success or throttle, 410 expired/off/unknown, 400, 429; always
  `Cache-Control: no-store`; the token is never logged.

### What the client sees

1. `GET /connect-link/{token}` — a **passive** branded landing page. Previews
   (chat unfurlers, scanners) never start anything.
2. A deliberate POST (`startConnectLinkAction`) creates a short-lived
   `ConnectSession` bound to the link, and sets an httpOnly `cbx_connect_link`
   cookie (path `/connect-link`) holding `<linkId>.<nonce>` — **not** the link
   token. Only the nonce's SHA-256 is stored (`ConnectLink.activeBrowserNonceHash`).
   The session id alone never authorizes the picker; only the browser that
   started the session sees account names or can complete it. A second visitor
   to the same link while a session is in flight is refused, so a forwarded or
   leaked link cannot adopt someone else's authorization (it frees up when the
   session ends or expires). The landing page never reveals the picker.
   The same POST also binds the OAuth round trip to this browser: the session
   stores the SHA-256 of a random secret (`ConnectSession.browserBindingHash`),
   the secret goes in an httpOnly `cbx_cs_<sessionId>` cookie (path
   `/integrations`), and the provider callback only proceeds when that cookie
   comes back. A provider URL copied to another browser lands on a neutral
   `/connect/{sessionId}` page and changes nothing. A resumed start in the same
   browser reuses the session and its cookie.
3. Provider consent, then `/connect-link/continue`: a picker for the one
   account (or an error / retry), then a neutral completion state.

Landing, start and select are IP-rate-limited. The pages carry
`<meta name="referrer" content="no-referrer">` and a `noindex` robots `<meta>`
tag (page metadata, not response headers).

### Concurrency and exactly-once

- The session is created first, then **bound** with a compare-and-set on
  `ConnectLink.activeSessionId`. The loser of a race cancels its own session.
- `connectTargets` refuses a link session unless exactly one target is sent and
  the link is still bound to that session.
- The link is **consumed inside the persisting transaction**
  (`connectAndPersist`'s `onPersisted`, and the reconnect transaction): expiry,
  revocation and binding are rechecked in the same statement. A revoked or
  expired link rolls the whole connect back, quota included.
- A failed or denied attempt (`failSession`) releases the binding
  (`activeSessionId` only; the browser nonce hash stays), so an otherwise-valid
  link stays retryable and the returning browser still sees why it failed
  (`/connect-link/continue?error=…`). The next start overwrites the nonce.
- A link with no issuer user and no issuer workspace token is unusable
  (attribution must survive). A link issued by an account token keeps its
  `issuerUserId` (the owner) and is covered by the account-token revocation
  below, not by this rule.
- Standing is rechecked at commit (`selectConnectLinkTargetAction`): issuer
  present and still an owner/`superAdmin` member of the workspace, workspace not
  scheduled for deletion, owner not blocked.
- A link made by a person (Settings, MCP OAuth, an account token's owner) lives
  only as long as that person's admin access: creating a link and every Connect
  click lock the issuer's membership row (`FOR SHARE`) and refuse once it is
  gone or no longer admin (a platform-support session has no row and counts only
  while the owner's consent window is open, see `docs/support-access.md`), and a
  removal or demotion revokes the person's links of that workspace in its own
  transaction (`revokeByIssuerUserInWorkspace`).
  A link made through an MCP OAuth grant also locks the grant's consent row, so
  one created while the grant is being revoked cannot survive it. The same locks
  (`lockLiveIssuer`) guard the one-off `connectLinkService.create`, and the
  issuer is rechecked on every start (`startSessionForLink`, connect and
  reconnect alike) and, for a reconnect link, again inside the transaction that
  saves the new auth (`completeReconnect` → `assertIssuerLive`), and in the
  transaction of every link-originated connect commit (`completeConnect`), so no
  caller of `connectTargets` can skip it. A credential that is gone is a 401
  (`INVALID_CHATBOT_TOKEN`); a valid credential whose person lost admin access is
  a 403 (`connectLinkIssuerNotAdmin`). A link a platform-support session issued
  (issuer with no membership row) is turned off when the support window is closed
  and again when a new one opens (`workspaceSupportAccessService`), so it never
  comes back; the support lookup runs on the same transaction and holds the
  workspace row `FOR SHARE`. Account deletion removes consents and account tokens
  before memberships and links, the order `lockLiveIssuer` locks them in. The auth route
  does not expose `/oauth2/delete-consent`: every revoke goes through
  `McpOAuthService.revokeGrant`.
- Deleting an account API token revokes every still-claimable link it issued
  (`issuerCredentialId = account:<id>`) **in the same transaction** as the
  delete: if the revoke fails, the token is not deleted.

### Reconnect

`reconnectConnectionId` is resolved server-side to the existing connection; the
re-granted identity must match, so the inbox, flows and history survive.
A mismatch or deleted target fails without creating a replacement. The column
has no FK so deleting the target never turns a reconnect into a fresh connect.

### Callbacks

With a `callbackUrl` (HTTPS, no credentials), the **row is the durable event**:
consuming or expiring a link sets `callbackNextAttemptAt` in the same write.
The `sweepConnectLinks` schedule (every minute, locked) records each expiry
once, then claims due rows (`FOR UPDATE SKIP LOCKED`, 2-minute lease) and POSTs
with an SSRF check and a connection **pinned to the validated IP**, redirects
not followed, 10 s timeout. The URL gets the same SSRF check when the link is
created (a private / loopback / unresolvable host is a 400), so a URL that can
never be delivered is rejected up front. The sweep only walks single-account
links: a standing link's attempts owe no callback, so it skips them (a partial
index serves exactly that scan).

Headers: `x-chatbotx-event-id` (`{linkId}:{connected|expired}`, identical on
every retry), `x-chatbotx-timestamp`, `x-chatbotx-signature` =
`sha256=` HMAC-SHA256 over `{timestamp}.{body}` keyed by `callbackSecret`.
Delivery makes 8 attempts in total, waiting 60 s, 2 min, 4 min and so on,
doubling up to about 64 min before the last attempt; the 6 h cap is never
reached by those 8 attempts. A blocked/frozen workspace is a bare return
(invariant 15): the row is retried once its lease lapses, **every 2 to 3 minutes
(the 2-minute lease plus up to one scanner tick) for as long as the workspace stays blocked** (no attempt is burned and the row
never gives up). The same holds for an infrastructure error before sending. Right
before each POST the row is re-claimed with a conditional update on the value
it was claimed with; a row another scanner took over since is skipped, so a slow
batch cannot post one event twice. `connectLinks.get` / `list` report
`callbackStatus` (`pending`, `delivered`, `failed`), `callbackAttempts` and
`callbackSettledAt`, plus `callbackLastError` (`http_<status>`,
`blocked_or_unresolved`, `request_failed`, …; never a response body). A `404` or
`410` answer is final: the row gives up at once instead of using the remaining
attempts. An unresolvable or blocked host is retried (a transient DNS failure
must not drop the event) but never POSTed to; those retries **do count** toward
the 8 attempts. IPv6-only hosts are not supported (A lookup only). A callback
URL whose DNS lookup fails when the link is created answers `503` (retry), not a
`400`; only a blocked/private address is a `400`. A revoked link sends no
callback. `occurredAt` and `eventId` are identical on every retry.

Receivers should verify the HMAC in constant time, reject timestamps older
than about 5 minutes, and dedupe on `x-chatbotx-event-id` (delivery is
at-least-once).

### Retention

Finished links are deleted 90 days after the event, measured from
`COALESCE(consumedAt, revokedAt, expiresAt)`. A consumed or expired link waits
for its callback to be delivered or abandoned; a revoked link is purged without
waiting for its callback. Status stays pollable until
then. Workspace deletion cascades (`ConnectLink.workspaceId` is indexed).

## Provider inventory

| Channel | Login / pick | Reconnect | Stable external identity |
|---|---|---|---|
| Instagram (direct) | OAuth, one account | session reconnect | IG user id |
| Instagram via Facebook | OAuth, picker of linked accounts | session reconnect | IG business id |
| TikTok | OAuth, one account | session reconnect | TikTok open id |
| Messenger | OAuth, Page picker | session reconnect | Page id |
| Threads | OAuth, one account | session reconnect | Threads user id |
| Zalo | OAuth, one account | session reconnect | OA id |
| WhatsApp | Embedded signup via `ConnectSession` (builder only) | builder session reconnect | phone number id |

Credential-only integrations are outside this flow. Facebook Ads rides
Messenger's callback and is refused. LeadConnector is refused too: it is
connected from the workspace's settings or with `connections.create` (see
[LeadConnector](leadconnector.md)).

**WhatsApp** uses `ConnectSession` for the builder connect, reconnect and CAPI
transport, and its own `WhatsappSignupSession` for number selection. It is not
a generic registry provider, and a connect link is **not implemented yet**;
see [WhatsApp connect](whatsapp-connect.md) and "Open items".

## Product assumptions (agree before quoting an agency)

These are defaults, not decisions the platform owner has signed off:

- **Billable unit**: each newly connected external account consumes the existing
  channel quota unit of its workspace owner.
- **Reconnect** of an existing connection consumes nothing extra.
- **Branding**: the link URL uses the origin the issuer is on (builder URL or the
  tenant's own domain); only a request with no origin (API/CLI/MCP) falls back
  to the tenant's custom domain, then the broker; the landing page is neutral, with the provider name and the
  workspace name. Provider consent screens are owned by the provider and show
  the platform's (or reseller's) app.
- **Sizing**: peak provisioning, reconnect storms and message/comment traffic
  must be sized separately from the 1k–10k monthly active accounts.

## Acceptance (needs real provider accounts)

Not verifiable in CI; track each as "unverified" until done:

- Logged-out connect and reconnect per OAuth channel, including multi-account
  selection; wrong account rejected; another client's account not adoptable.
- Instagram (direct and via Facebook): inbound DM, reply via API, comment
  automation, comment-anchored private reply, follow-up eligibility before and
  after the recipient interacts.
- TikTok: DM receive/answer, public comment reply, Comment-to-Message on a
  provider-classified high-intent comment, ordinary-comment outcome, and the
  missing-scope outcome (`connect_error=scope_missing` → actionable message).

## Open items

- WhatsApp connect link (public signup-session flow).
- Real-account acceptance above.
- Agency billing/branding decisions above.

## Templates

`ConnectLink`, `ConnectSession` and `AccountApiToken` are credential-bound and
never template-copied. Template decision: **none of the above**.
