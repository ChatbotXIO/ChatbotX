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
token likewise revokes the links it issued, in the same transaction.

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
provider in this workspace. Settings → Channels → **Connect link** calls the
same `issueConnectLink` function (invariant 23).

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
  present, workspace not scheduled for deletion, owner not blocked.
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
never be delivered is rejected up front.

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
Messenger's callback and is refused.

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
