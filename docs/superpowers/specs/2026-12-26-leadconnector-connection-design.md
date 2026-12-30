# LeadConnector (GoHighLevel) connection — design

Date: 2026-12-26 · Status: approved; amended 2026-12-27 after the sign-in tests

"HighLevel" below means GoHighLevel. "Sub-account" is what its API calls a *location*.
Items marked **(my call)** were not decided by the user and can be overruled.

## Intent

A workspace can connect one HighLevel sub-account from **Settings → Integrations →
LeadConnector → Connect**, signing in with HighLevel OAuth2 through the user's own
marketplace app, **ChatConnectX** (appId `<app id>`).

This is the foundation for a flow node, built in a later session, whose contact actions are:
get, search, create, upsert and delete contact, each with a test request and
"JSON path → custom field" mapping. Opportunity actions are expected too. This session
delivers the connection only.

White-label owners resell ChatbotX under their own brand, so they can give the integration
any name they like.

## Goals

1. Connect, see which sub-account is connected, reconnect, disconnect.
2. HighLevel's own account chooser is the only account picker.
3. Works for both sub-account users and agency users.
4. The stored connection stays usable: tokens refresh safely when a caller uses them, so the
   future flow node only has to ask for a valid token.
5. White-label owners can rename the integration for their customers.
6. Agents can read, start, verify, refresh and disconnect it through the existing
   connections API, CLI and MCP.

## Non-goals

- Flow node, trigger actions, contact or opportunity calls, syncing, imports.
- HighLevel webhooks (install, uninstall, contact events).
- Several sub-accounts on one workspace.
- Publishing ChatConnectX or preparing its listing and review material (see "Going live").
- A general "rename any integration" feature.

## Anti-goals

- An account picker of our own.
- Reporting "connected" when we hold only an agency token and cannot reach a sub-account.
- "GoHighLevel" or "HighLevel" appearing in our customer-facing UI, URLs or messages.
- Losing the connection because two processes refreshed the same token.
- Tokens or the client secret in logs, API responses, errors or client props.

## Approaches considered

1. **Shared connection system, as Google Ads uses (chosen).** `ConnectSession` +
   `CONNECTION_REGISTRY`. Gives one-time sign-in state, reconnect, health states and the
   existing public API. More pieces to register up front. Google Ads is the model for storage
   and sessions only: it is refused by the generic connections API
   (`assert-generic-provider-allowed.ts`), and `leadConnector` must **not** be on that list.
2. **The older Google Sheets path.** Quicker, but it uses the legacy JSON-state callback that
   the code already plans to delete, and needs its own API endpoints.
3. **Install from HighLevel's marketplace, then match the install to a workspace.** Rejected:
   an install does not say which workspace it belongs to.

The user proposed no picker of ours because HighLevel already has one. Approach 1 remains
the choice for the API, reconnect and health handling.

## What users see

```
Settings → Integrations
  LeadConnector                                     [Connect]
     → HighLevel sign-in, choose account, approve
  LeadConnector   Connected: <account name>        [Disconnect]
  LeadConnector   <account name> · Needs reconnecting [Reconnect] [Disconnect]
```

- Returning from HighLevel lands on this row, already connected. No extra confirm step.
- Cancelled or failed sign-in: back on the same row with a plain message and Connect available.
- Disconnect asks for confirmation. It stays available after a trial expires (invariant 14).
- **(my call)** The row is hidden when no HighLevel app keys are configured for the
  workspace, unless a connection already exists. This also keeps the feature dark until keys
  are entered.
- **(my call)** Who can connect: the same members who can connect Google Sheets today.
- **(my call)** The row uses a neutral icon, not a HighLevel logo.

## HighLevel app configuration

**Scopes (7):** `contacts.readonly`, `contacts.write`, `opportunities.readonly`,
`opportunities.write`, `oauth.readonly`, `oauth.write`, `locations.readonly`.

The user first chose a set of 11 ("B"). On 2026-12-31 the four that no call uses were removed
(custom fields, tags, users and workflows, all read-only). The two `oauth.*` scopes
are needed because HighLevel gives agency installers an agency token that must be exchanged for
a sub-account token. New apps installable by both audiences must allow bulk install, so this
case cannot be switched off.

**Redirect path:** `/integrations/crm/callback`, on the origin already resolved by
`buildProviderCallbackUrl` (broker for platform keys, the reseller's domain for their own).
Register the production broker URL and the local development URL. The path is brand-neutral.
The settings route also uses the slug `crm`.

**Changes to ChatConnectX** (scopes, redirect URLs, creating a client key) are made with the
HighLevelMarketplaceDev tools and only after the user approves the exact list of changes.
The client secret goes straight into platform credentials; it is never written to the repo.

## Sign-in flow

1. Connect creates a `ConnectSession` and opens HighLevel's **white-label** authorize page
   (`https://marketplace.leadconnectorhq.com/v2/oauth/chooselocation`) with the client id,
   redirect URL, scopes, `version_id` and the session's one-time `state`. This is the white-label
   install link the developer portal shows. For the draft, `version_id` equals the app id.
2. The callback exchanges the code at `POST https://services.leadconnectorhq.com/oauth/token`.
   Codes last five minutes and work once.
3. The granted scopes are checked. If a required one is missing, the connect fails with a
   message to approve all permissions.
4. By `userType` in the response:
   - `Location`: use it directly.
   - `Company`: list installed locations (`GET /oauth/installed-locations`, all pages) and take
     the one whose `installedAt` falls inside this sign-in: not before the later of the connect
     session's start less 5 seconds (clock difference) and the start of the code exchange less
     60 seconds. The bound is fixed before the first request and does not move when an empty
     listing is retried. Exchange it through
     `POST /oauth/location-token`. The agency token is then discarded, never stored.
     Never guess: anything other than exactly one match fails. (User approved 2026-12-27.)
   - More than one sub-account: fail with "Choose one sub-account and connect again". None:
     fail with "No sub-account was approved".
5. Read the sub-account's name (`GET /locations/{locationId}`). If only this read fails, still
   connect and show the location id as the name.
6. Save the connection and return to the settings row.

Steps 2 to 5 all happen inside the provider's `exchangeCode`, so the rest of the system only
ever sees a sub-account token. This includes `User.connectionAuthorizations`, which the
engine writes. The provider is single-account: one candidate, connected automatically. Today
the callback skips auto-connect for sessions started in the builder; that must be handled
for this provider without changing behaviour for existing ones.

**First task: check real behaviour before building on it.** Documentation does not settle
these. Use the sandbox agency or a test sub-account with a small throwaway script:

- What an **agency** user gets after choosing one sub-account, including when the app is
  already installed on others, and whether `approvedLocations` holds only the chosen one.
- That the sub-account token from the agency exchange has its own refresh token and still
  refreshes once the agency token is discarded.
- Where the app id comes from: `GET /oauth/installed-locations` requires it. It appears to be
  the part of the client id before the hyphen.
- Whether an unpublished (draft) ChatConnectX can be installed for testing.
- Which error a reused or revoked refresh token returns.

If an agency user cannot get down to one sub-account through HighLevel's chooser, **stop and
bring it back to the user**. Do not add a picker without asking.

**Test setup.** Approval of the ChatConnectX changes (scopes, local redirect URL, client key)
comes first, because nothing can be tested without them. Use a HighLevel sandbox agency for
the agency case and one of its sub-accounts for the other. **(my call)** If a draft app cannot
be installed, ask to create a separate private test app with the same settings, rather than
publishing ChatConnectX early.

## Verified behaviour (sandbox, 2026-12-26 and 2026-12-27)

- A draft app can be installed through its white-label link. The app id is the part of the client
  id before the hyphen.
- Every sign-in, including a sub-account user's, returned `userType: "Company"`,
  `isBulkInstallation: true`, no `locationId` and no `approvedLocations`. Asking for
  `user_type=Location` was ignored. HighLevel's docs say a sub-account user gets a `Location`
  token, so both are supported.
- `installed-locations` lists every account with the app. The chosen account's `installedAt` was
  0.05 to 0.2 seconds before the callback, and is updated on reinstall.
- An account that already has the app cannot be chosen again: Agency View shows no Install button
  and Sub-Account View says to switch back. No callback happens.
- `location-token` returns 201 with its own refresh token, which refreshes without the agency
  token. The response repeats both tokens as `accessToken` and `refreshToken`.
- Re-sending a used refresh token 0.3 seconds later returned 200 with the same `refreshTokenId`.
  How long that lasts is unknown, so the code must not depend on it.
- Errors: wrong secret 401 `"Invalid client credentials!"`; unknown refresh token 401
  `"Invalid refresh token"`; app removed 400 `invalid_grant`; any call after removal 401
  `"Invalid JWT"`. The two 401s on refresh differ only in `error_description`.
- Endpoints used `Version: v4`.
- Removing the app with a sub-account token (2026-12-27) returned 200 `{"success": true}`, killed
  that account's tokens only, and let the account be chosen again. The other account kept working.
- `installedAt` can also be slightly after the callback (0.4 seconds once), so the window has no
  upper bound and an empty first listing is retried once. The listing still showed a removed
  account 0.4 seconds later; that can only cause a refusal, not a wrong pick.
- The 60-second bound (amended 2026-12-27) keeps overlapping sign-ins in one agency apart: a
  session can be 10 minutes old, but installs were stamped within half a second of the callback.
  Approvals within a minute of each other can still be refused, or in rare cases pick the other
  account while the newest one is not listed yet. The server clock must be accurate.

## Tokens

- Access tokens last about 24 hours. Refresh tokens last up to a year and are **single use**:
  each refresh returns a new pair and kills the old one.
- All refreshing goes through the existing locked path (`authStore.withLock` /
  `connectionService.refresh`), and the new pair is saved before use. Nothing else may call
  HighLevel's refresh.
- The SDK retries a refresh several times inside a 10-second lock. All attempts and the waits
  between them must fit inside it.
- An invalid or revoked refresh token marks the connection **needs reconnecting**. A timeout,
  429 or 5xx does not. If HighLevel used the token but its reply was lost, the retry fails as
  invalid and the user reconnects; this rare case is accepted.
- A health check must not refresh by itself. If the access token has expired, refresh through
  the locked path first and then check. An expired access token alone is not a revoked
  connection. `connectionService.verify` never refreshes today, so this needs a change there,
  limited to this provider, and an update to the public operation's description.
- **(my call)** No scheduled refresh. A connection unused for a year needs reconnecting.

## Disconnect and reconnect

- Disconnect deletes our stored tokens and removes the app from **that one sub-account**, using
  the sub-account token (`DELETE /marketplace/app/{appId}/installations` with `locationId`),
  never an agency token. Otherwise HighLevel offers no way to choose the account again.
  (User approved 2026-12-27.) It is skipped when another workspace holds the same sub-account.
  If the removal fails, the local disconnect still completes. The `Connection` row is deleted
  with its integration, so a failed removal is reported by the disconnect result only.
- A sign-in that fails after installing removes the app from the account it just installed on,
  unless any workspace is using that account.
- If our token is dead but the app is still installed, the user must remove the app in HighLevel
  before connecting again. The row and the "no account" message say so.
- Reconnect must return the same sub-account. A different one is refused with "Disconnect
  first to use another account".
- **(my call)** A sub-account can be actively connected to **one workspace at a time**. This is
  how the shared connection system already behaves. Connecting it elsewhere fails with "This
  account is already connected to another workspace", without naming that workspace.
- If someone uninstalls the app in HighLevel, we find out on the next call or refresh and
  show "Needs reconnecting".

## Custom name

- One optional name per white-label tenant, set in **Manage → Branding** by the active
  reseller. Trimmed, up to 50 characters. Blank means "LeadConnector".
- Resolved from the **workspace's** tenant (not the viewer or its owner), and only while that
  tenant is active. Otherwise the default is used. Root workspaces always use the default.
- Used everywhere customers see the integration: settings row, buttons, dialogs, messages.
  The future flow node must read it from the same place. Provide one shared resolver.
- Plain text, escaped, not translated. Existing messages take it as a parameter.
- API, CLI and MCP keep the fixed id `leadConnector`.
- HighLevel's approval page shows the marketplace app's own name (ChatConnectX), which this
  setting cannot change. The field's help text says so.

## App keys

- New platform credential type `leadConnector`: client id (public) and client secret (secret).
- Same rules as the other providers: ChatConnectX keys are the platform default, and a
  reseller can enter their own HighLevel app instead. The card shows the redirect URL and
  the scopes to register.
- The refresh token belongs to the app that issued it, so a connection keeps refreshing with
  the client id it was created with, even if the configured app changes later.
- **(my call)** If only that app's secret is rotated, existing connections keep working: use the
  currently configured secret when the client id matches, otherwise the stored one. HighLevel
  rejecting the client is a configuration error, not "needs reconnecting".

## Storage and code shape

- New integration type `leadConnector`, package `integrations/leadconnector`, and table
  `IntegrationLeadConnector` (following the naming convention): workspace, integration,
  auth, location id, company id, location name. Unique per workspace; indexed foreign keys;
  removed with the workspace (invariant 24).
- `Tenant.leadConnectorName`, nullable text.
- **(my call)** The whole auth value (access token, refresh token, client secret) is encrypted
  before it is saved, using `encryptUtils` through the binding's `authCodec`, as Facebook Ads
  does. (Existing integrations are mixed: Klaviyo, Mailchimp and SendGrid also encrypt, while
  Google Ads and Google Sheets do not.) The shared `makeAuthStore` reads and writes the column
  as is, so refresh needs a store that decrypts on load and encrypts on save.
  `rotate-encryption-key.ts` does not cover integration rows today; that stays a known limit.
  A test asserts that no token or secret is readable in the stored row.
- The callback route derives the provider from the URL slug, so `crm` needs an explicit
  mapping to `leadConnector`, both when building and when receiving the callback.
- All HighLevel calls live in the integration package, with the API version header each
  endpoint documents.
- Migrations are generated and shown, never applied without the user's approval.

## API

The existing `/v1/connections` and `/v1/connect-sessions` operations must work for
`leadConnector` with no new endpoints. The browser approval step is still done by a person.
The rename and app-key settings are platform administration and exempt (invariant 23). Run the
`cli-mcp-docs` skill at the end.

## Done when

- A sub-account user and an agency user can each connect, and the right sub-account is shown.
- Cancel, missing permission, several sub-accounts, an account held by another workspace,
  wrong account on reconnect and expired session each show a clear message and leave no half-made connection.
- Tests cover: both token types; the failure cases above; single refresh under concurrency;
  revoked versus temporary failure; no secrets in responses or logs; name resolution for root,
  active, suspended and blank; the hidden row; API connect and disconnect.
- A reseller's renamed row appears for their customers and nowhere else.
- `pnpm lint` and type checks pass for the touched packages. `docs/` gets a feature page and
  `docs/tenancy.md` gets the redirect URL row.

## Going live (outside this build)

ChatConnectX is a public app in draft. Publishing it needs HighLevel's review: logo, tagline,
description, at least three screenshots, support contact, and demo videos of the flow and of
the scopes. The scopes demo is easier once the flow node exists, so **(my call)** submit after
that. Until then, treat this as testing-only.

## Left to the builder

File layout, component structure, exact copy, error-code names, HTTP client details, and how
the automatic finish after the callback is implemented, within the rules above.
