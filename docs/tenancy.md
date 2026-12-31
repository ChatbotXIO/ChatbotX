# White-label tenancy

ChatbotX supports white-label resellers: a reseller runs a branded instance on
their own domain, with their own end-customers, fully isolated from the platform
and from every other reseller. This is modeled by a first-class **`Tenant`** table
(the Auth0-tenant / Vercel-team / Stripe-Connect shape).

## The model

| Concept | Where | Notes |
|---------|-------|-------|
| Tenant | `Tenant` table (`packages/database/src/schema/enterprise/tenant.ts`) | A white-label instance. Holds identity + lifecycle (`status`: `active`/`suspended`) + branding (logos, theme, custom CSS/JS, email templates). |
| Root tenant | `ROOT_TENANT_ID = "1"`, `ownerId` NULL | The platform / main site. Seeded by the `add_tenant_tables` migration. Every default `tenantId` resolves here. |
| Reseller tenant | `Tenant` row with `ownerId` → the reseller `User` | One per reseller (`Tenant_ownerId_key`, partial unique on non-null `ownerId`). |
| Sub-account | `User` row with `tenantId` → a reseller tenant | The reseller's end-customer, isolated inside that tenant. |

**Deleting a reseller** (owner self-deletes via `/account/delete` or `DELETE /v1/me`) suspends the tenant, deletes every sub-account first, then deletes the `Tenant` row and the owner together; see `docs/account-deletion.md`.

`ROOT_TENANT_ID` is defined in `packages/database/src/partials/shared.ts` (not in
`tenant.ts`) so the eager constant sits outside the `tenant.ts` ↔ `auth-user.ts`
circular FK; it is re-exported from `@chatbotx.io/database/schema`.

### Keys

- **`User.tenantId`** — defaults to `ROOT_TENANT_ID`. Email is unique *per tenant*
  (`User_email_tenant_key`), never globally — the same email can exist as fully
  separate accounts across tenants.
- **`Workspace.tenantId`** — owner-derived, via
  `workspaceService.resolveWorkspaceTenant` (`packages/business/src/workspace/service.ts`):
  a sub-account inherits its own tenant; a plain platform user gets the root
  tenant; a reseller owner chooses between **their tenant and root by the host the
  request came in on** — their tenant on their own custom domain, root on the
  platform host (or any other host). The host tenant is resolved server-side
  (`resolveRequestTenantId`, from `x-domain`) and is never taken from the client.
  With no request context (`hostTenantId` undefined — workers, scripts) the
  owner-derived tenant is kept. `resolveTenantForOwner` stays for sub-account
  provisioning and the admin console, which pass their tenant explicitly. A
  reseller's root-tenant workspaces use the platform's branding and credentials
  (`resolveCredentialOwnerIdForWorkspace` keys off `workspace.tenantId`). Existing
  workspaces are not migrated between tenants.
- **`CustomDomain.tenantId`** — the host → tenant routing key (was `userId`).

When adding a column with `Record<ChannelType, …>`-style fan-out, remember the
relational-query wiring: a new table needs both an `import` and a spread in
`packages/database/src/relations/index.ts` (see `AGENTS.md` invariants).

## Invitation links

An invitation URL is issued on the host that currently serves its workspace:
the workspace's own tenant when that tenant is active and has an active custom
domain, otherwise the platform host. Invitation validation resolves the same
serving tenant from the request host, so a reseller domain cannot resolve a
root or another reseller's invitation. Suspending a reseller tenant, or
removing its active domain, moves invitation issuance and validation back to
the platform host until the tenant has an active domain again.

## Auth scoping

Tenant scoping lives in `packages/auth/src/tenant-context.ts` and `server.ts`.

- **`withTenant(tenantId, fn)` / `getTenantId()`** — an `AsyncLocalStorage` binding.
  `getTenantId()` defaults to `ROOT_TENANT_ID` (never null), so the main site and
  any unbound context fail safe to the platform.
  The optional `{ provisionedByOwner: true }` marks an account creation by the
  authenticated tenant owner (read with `isProvisionedByOwner()`, see
  [Self sign-up](#self-sign-up)). It is ignored on the root tenant, is never set
  from a public auth route, and a nested `withTenant` does not inherit it.
- **Tenant-scoped drizzle adapter** (`createTenantScopedAdapter`) — every better-auth
  `User` lookup *by email* and every `User` insert is constrained to the bound
  tenant. Lookups by id/token are untouched, so sessions stay tenant-neutral.
- **Reseller-owner fallback** — on the reseller's own domain the bound tenant is
  their reseller `Tenant`, but the reseller's own account lives in the root tenant
  (they signed up on the main site). When a scoped email lookup misses, the adapter
  resolves `Tenant.ownerId` and retries by primary key, additionally constrained to
  `tenantId = ROOT_TENANT_ID` — the fallback resolves only the owner's root-tenant
  account, never a user row parked in any other tenant. So a reseller signs in on
  both the platform URL and their own domain; their sub-accounts only on the domain.
  This applies to every auth method, including OAuth social sign-in: a social
  sign-in with the owner's email links to the owner's existing root-tenant account
  instead of creating a tenant-scoped duplicate (both social providers verify
  mailbox ownership, so whoever presents the owner's email via OAuth is the owner).
  Correspondingly, the adapter's `create` wrapper stamps a newly-linked `Account`
  row with `ROOT_TENANT_ID` (not the bound tenant) whenever its `userId` is the
  bound tenant's owner, so the row matches the root-tenant `User` it belongs to —
  `Account.tenantId` has `onDelete: "restrict"`, so a mismatched stamp would block
  that reseller tenant's deletion.
- **OAuth state recovery** (`resolveTenantFromOAuthState`) — OAuth providers redirect
  to a redirect URI pinned per-credential (the reseller's own active custom domain for
  a tenant-owned credential, else the **broker host**, see below), so on `/callback/*`
  the request's `x-domain` may not match where the flow started. The tenant is instead
  recovered from the persisted OAuth `state` (its `callbackURL` carries the
  originating reseller origin, exposed by `resolveOAuthStateCallbackURL`). Fails safe
  to the root tenant.
- **Callback relay** — the registered callback host can differ from the originating
  branded host (inherited/platform credentials always land on the broker; a
  tenant-owned credential lands on the reseller's own domain even when the flow
  started on the platform host). Landing anywhere but the originating host would mint
  the session cookie somewhere the user isn't. So on the `/callback/*` leg the auth
  route bounces the callback (same `code` + `state`) back to the originating branded
  host before better-auth processes it, so the session cookie is set on the host the
  user is actually on. `skipStateCookieCheck` makes this cross-host hand-off safe
  (state lives in the DB, not only the cookie). This mirrors `resolveRelayTarget` in
  `apps/builder/src/lib/oauth-referer.ts`, the same relay the channel integrations use
  (`integrations/[...integration]/callback.ts`) — it relays whenever the callback host
  differs from the originating `referer` host.

The auth route (`apps/builder/src/app/api/auth/[...all]/route.ts`) binds the tenant
with `withTenant` around the whole better-auth pipeline.

### Shared mobile app (sign-in without a domain)

The shared white-label app has no domain to send its first request to, so
`POST /api/auth/mobile/discover` (`packages/auth/src/mobile-discover.ts`) is the one
sign-in path that reads accounts across tenants. It works only on the platform host
and only when `MOBILE_SHARED_APP_ENABLED` is on; anywhere else it answers 404.

- **Candidates** (`userService.listWhitelabelAccountsByEmail`): the sub-accounts of
  that email, plus the root-tenant account when it owns a tenant. The tenant must be
  active with an active custom domain, and the account must not await deletion. A
  plain platform account is never a candidate. When an owner also has a sub-account
  with that email in their own tenant, only the sub-account counts, as on the domain.
- **What is revealed.** Only whitelabels whose password matched are returned. Unknown
  email, wrong password, suspended tenant and plain platform account all give the same
  401 after at least three password hashes. The candidate list says whose customer
  an email is, so never return it to a caller who has not proven the password.
- **Forgot password** (`POST /api/mobile/password-reset`) uses the same candidates and
  the same 404 rule. It answers before looking them up, then sends each mail inside
  `withTenant` of its whitelabel.
- **After that** the app talks to the whitelabel's own domain, where the normal
  tenant scoping above applies.

The endpoint is described in [mobile-auth.md](developer/mobile-auth.md#shared-white-label-app).

### Mailed auth links

The reset-password, email-verification and magic-link mails carry a token, and the
request's host comes from headers the client controls (`Forwarded`,
`X-Forwarded-Host`, `Host`). `resolveMailLinkOrigin`
(`packages/auth/src/mail-link-origin.ts`) therefore uses the request's host only
when it is an active custom domain of the active tenant the request is bound to
(`withTenant`), over `https` on the default port. A caller that sends such a mail
for a tenant must therefore bind that tenant. Every other request gets the
`NEXT_PUBLIC_BUILDER_URL` origin, and the mail is still sent. The link and the brand link use that same origin; only the
path and query of better-auth's URL are kept. A new mail that carries a token
must build its link the same way, not with `getPublicOriginFromRequest`.

### Per-tenant social OAuth (Google, Facebook)

better-auth freezes social-provider config at init, so one auth instance can sign in
with only one app per provider. To give each reseller their own consent screen,
`apps/builder/src/lib/auth/auth-instances.ts` builds and caches a separate auth
instance per distinct credential (reseller's own app, else platform default), keyed
by `(provider, clientId)`. All instances share the same secret/cookies/adapter, so
sessions are interchangeable. `route.ts` dispatches the social/callback legs to the
right instance (provider read from the `/callback/<provider>` path or the
`sign-in/social` body) and uses the default `auth` instance for everything else.

Providers are listed in `SOCIAL_PROVIDERS` (`packages/auth/src/server.ts`); a tenant
sees a provider's button only when its credential resolves
(`resolveEnabledProvidersForDomain`). **Facebook login reuses the existing Meta app
credential** stored under `type: "messenger"`, so resellers don't register a second
Facebook app just to sign in.

The OAuth `redirect_uri` is pinned per-credential in `buildSocialProviders`
(`packages/auth/src/server.ts`, via `AuthConfig.socialRedirectOrigin`):
`apps/builder/src/lib/auth/auth-instances.ts` resolves it to the reseller's active
custom domain for a tenant-owned credential (their own app, on a non-root tenant),
else the broker host. A reseller using their own provider app registers the callback
URL on **their own domain** (`{their-domain}/api/auth/callback/<provider>`) when they
have an active custom domain, otherwise the *broker* callback URL
(`{broker}/api/auth/callback/<provider>`) — the manage-credentials UI shows the exact
URL to register. The instance cache key folds in the redirect origin, so activating a
custom domain resolves to a fresh instance instead of reusing one pinned to the
broker. Either way, when the callback lands on a host different from where the flow
started, it relays back to the originating host (see "Callback relay" above) so the
session lands there.

## OAuth broker (the "white-label URL")

OAuth providers (Google, Facebook, TikTok, …) only accept a fixed allowlist of
redirect URIs — wildcards are rejected, so a URI must be registered explicitly. Every
OAuth flow (social SSO **and** channel integrations) uses the origin registered for
the credential in use: the **broker** — a dedicated, brand-neutral host, same pattern
as GoHighLevel's `marketplace.leadconnectorhq.com` — for inherited/platform
credentials and self-hosted editions, or the reseller's **own active custom domain**
for a credential they configured themselves (`Credential.userId` set). Either way, if
the callback lands on a host different from where the flow started, it relays back to
the originating host so the code exchange and cookie write happen where the user's
session actually lives.

- **Config** — `NEXT_PUBLIC_BROKER_URL` (env). Optional; defaults to
  `NEXT_PUBLIC_BUILDER_URL` so single-domain deployments are unaffected. Resolved via
  `getBrokerUrl()` (`packages/auth/src/keys.ts`) and `getBrokerOrigin()`
  (`apps/builder/src/lib/oauth-broker.ts`).
- **Where redirect URIs come from** — `apps/builder/src/lib/provider-origin.ts` is the
  single source of truth: `resolveProviderOriginForCredential`/`buildProviderCallbackUrl`
  resolve to the reseller's active custom domain when the credential is tenant-owned
  (`userId` set) and their tenant has one, else the broker. SSO threads the same
  resolution through `AuthConfig.socialRedirectOrigin` (see "Per-tenant social OAuth"
  above); integrations call `buildProviderCallbackUrl()` in each
  `features/integration-*/libs/*.ts`, their connect/reconnect actions, and in
  `integrations/[...integration]/callback.ts` (the token-exchange `redirect_uri` must
  match the authorize-time one — always the same credential resolved on both legs).
  `trustedOrigins` includes the broker, the builder URL, and every active custom
  domain.
- **Relay targets** — `resolveRelayTarget` relays whenever the callback's host differs
  from the originating `referer` host, and only *to* an origin we control: the builder
  URL or an active custom domain. `sanitizeReferer` enforces the same allowlist, so an
  attacker-controlled `state` cannot drive an open redirect. (Integration `state` is
  not HMAC-signed; integrity rests on this origin allowlist plus the
  `workspace.ownerId === userId` ownership check in the callback. Signing `state` is a
  possible future hardening.)
- **No active domain** — a tenant-owned credential with no active custom domain falls
  back to the broker server-side (there's nothing else to register with the
  provider); the manage-credentials UI instead shows a literal
  `https://<your-domain.com>` placeholder so the reseller isn't misled into
  registering a host they don't control.

### Provider-console registration runbook

Register these exact URIs in each provider's developer console. For the
platform-owned app (or a self-hosted edition), `{origin}` = `NEXT_PUBLIC_BROKER_URL`
(or the builder URL). For a reseller-owned app, `{origin}` = the reseller's own active
custom domain:

| Provider | URI to register |
|----------|--------------------------|
| Google SSO | `{origin}/api/auth/callback/google` |
| Facebook SSO | `{origin}/api/auth/callback/facebook` |
| Google Sheets | `{origin}/integrations/google-sheets/callback` |
| Google Calendar | `{origin}/integrations/google-calendar/callback` |
| Google Ads (own `googleAds` credential / OAuth app, not the `google` one) | `{origin}/integrations/google-ads/callback` |
| TikTok | `{origin}/integrations/tiktok/callback` |
| Threads | `{origin}/integrations/threads/callback` |
| Messenger | `{origin}/integrations/messenger/callback` |
| Instagram | `{origin}/integrations/instagram/callback` |
| Zalo | `{origin}/integrations/zalo/callback` |
| WhatsApp webhook | `{origin}/integrations/whatsapp/webhook` |
| TikTok webhook | `{origin}/integrations/tiktok/webhook` |
| Threads webhook | `{origin}/integrations/threads/webhook` |
| Stripe Connect (web shop payments) | `{origin}/integrations/stripe/callback` — the Connect webhook `{origin}/api/payments/stripe/webhook/{credentialId}` is created automatically when the Stripe settings are saved |

Web shop payments follow the same split. A store's PayPal webhook is created on
connect at the **workspace's** own domain (`resolveWorkspaceAppUrl`: the
reseller's active custom domain, else the builder URL), and the shop links and the
Stripe/PayPal return pages a customer lands on use that domain too. A Connect or
PayPal webhook keeps the URL it was created with: after a reseller's domain changes,
save the Stripe settings again (the endpoint is replaced, new before old) or
reconnect PayPal. Missed events in between are not lost money — the order page and
the every-minute sweep ask the provider directly.

(The WhatsApp manual-connect flow registers a per-integration variant,
`{origin}/integrations/whatsapp/webhook/{integrationId}`, sent to Meta as
`override_callback_uri`.)

The platform-credential settings UI surfaces these URLs per provider (already resolved
to the correct origin) so resellers can copy the exact value into their own console.
Receive-side webhook URLs follow the same per-credential origin as OAuth callbacks —
inherited/platform credentials on the broker host, tenant-owned credentials on the
reseller's own active custom domain — since the provider cannot reach an unregistered
host either way. Webhook *receive* routing itself still dispatches by request host
(`app/integrations/[...integration]/webhook.ts`): the broker host resolves the
platform credential, any other (now correctly-registered) host resolves the tenant
credential for that domain.

A valid signature only proves the sender holds that app's secret, so a delivery that
arrives through the platform route or a custom-domain route is also judged at ingress
against the account it names (`createRouteScopedQueue`, `judgeRouteOwnership`): the
account must have been connected through the route's app, and the route's credential
owner must own the workspace or its tenant (the platform route claims only its app, so
reseller tenants that use the platform app keep working). A delivery of another app or
owner is dropped with a warning and never enqueued. An account that stored no app id
(connected before it was recorded) is still processed, but only for its own owner or
the platform, and with a warning so it can be counted. WhatsApp manual routes pin their
own number and TikTok, Telegram, LINE, SMS, voice and SMTP are signed with the
integration's own secret, so they are not judged here.

### Worker-safe credential owner (`resolveCredentialOwnerIdForWorkspace`)

`resolvePlatformOwnerId` / `resolveOwnerForWorkspace` are request-scoped: the host
(custom domain) wins, so they cannot run in a worker. Code that has only a
`workspaceId` and needs the same tenant-aware platform credential owner (for
example the Google Ads developer token (from the `googleAds` platform credential) resolved by
`integrationGoogleAdsService.resolveDeveloperToken` while refreshing the setup:
connect, the manual sync and the daily sync) uses `resolveCredentialOwnerIdForWorkspace`
(`packages/business/src/google-ads/owner.ts`). It is derived from the workspace
only: the tenant's `Tenant.ownerId` when `workspace.tenantId` is not
`ROOT_TENANT_ID`, otherwise `workspace.ownerId`. Because the builder resolves the
owner host-first and this helper workspace-first, they agree for a workspace
reached on its own tenant's domain; they can differ if a workspace is opened on
another host. It lives under `google-ads/` today; move it to a shared location
before reusing it for another provider.

## A reseller without white label

Losing white label suspends the tenant; nothing is deleted. On a billing
deployment:

- **Sub-account bots pause.** `resolveWorkspaceFreezeReasonById`
  (`packages/business/src/workspace-lifecycle/with-blocked-owner-guard.ts`)
  answers `ownerBlocked` for a workspace of a non-root tenant whose owner is not
  the tenant's owner, while the tenant is not `active` or the reseller's own
  status blocks access (an ended trial included). A `past_due` reseller does not
  pause them: their customers have already paid them. The check runs with each
  job, so they run again by themselves. The reseller's own workspaces follow the owner
  check alone.
- **MAC is the reseller's own again.** `userQuotaService.recountOwnMac` assigns
  the ledger sum of their own workspaces for the month being counted. Bot
  messages have no ledger on that month and wait for the monthly reset. The
  billing layer decides when to call it. Without a billing period, and with no
  MAC in the pool's ledger either, the count is kept.

## Default workspace

A user with no workspace membership gets a default workspace when they open
`/` (`ensureFirstWorkspace` → `workspaceService.ensureFirstForOwner`, locked
per owner), so setup does not wait on connecting a channel. Invited users
are not given an extra one. When a plan limit blocks creation, `/` falls back
to the workspace list.

## API-created workspaces

`POST /v1/workspaces` (account API token, scope `workspaces:provision`) calls
`workspaceService.create` with `hostTenantId` taken from the request host
(`resolveRequestTenantId`) — never from the body — so a reseller's agency
provisions into that tenant when it calls the reseller's domain, and into root
otherwise. Listing is restricted to the host's tenant, and an account token
acting inside a workspace is refused for a workspace hidden on that host. See
[connect-links.md](connect-links.md).

## Default template for new workspaces

A tenant owner can pick one template that is installed into every workspace created
under the tenant: the reseller at `/manage/default-template` (cloud), the super admin for
the root tenant at `/admin/default-template` (every edition). They enter the template's
**Template ID** (`Template.id`) and **Template Key** (its share token); the share panel and
`templates.getLink` show both. Existing workspaces are never touched.

A template's share link is always built on the host serving its workspace
(`resolveTemplateShareUrl`, on `resolveWorkspaceAppUrl`): the tenant's active custom domain
when it has one, whichever host the publisher is browsing. The share page's logo and its
sign-in link follow the host the visitor opened, so a white-label link stays white-label.

- **Data.** `TenantDefaultTemplate` (one row per tenant, PK `tenantId`, cascades with the
  tenant and the template) holds `templateId`, `keyHash` (the SHA-256 of the key at the
  time it was entered) and `encryptedKey` (that key, encrypted with the tenant-bound AAD
  `tenantDefaultTemplate:<tenantId>`). Only the settings page of the tenant's own admin
  reads it back, so the saved ID and key stay shown after the publisher rotates the share
  link; the table is not cached. `TemplateInstallation.installSource` (`manual` | `tenantDefault`, default
  `manual`) records how a copy came to exist; retries and syncs never rewrite it.
- **History.** `TenantDefaultTemplateEvent` is append-only: every save, and every clear that removed a default, writes one row
  (`action` set | cleared, the template, the acting user, the time) in the same transaction
  as the change. `templateId` has no foreign key, so the history outlives a deleted template;
  the actor is nulled if the user is deleted; the rows go with the tenant. A workspace that
  should have received the default but did not can be found by comparing the tenant's
  workspaces created while a default was set against their `tenantDefault` installations;
  why it was skipped is only in the log (`Skipped the tenant default template`).
- **Settings** (`tenantDefaultTemplateService`, `enterprise/tenant`): `set` answers a
  missing, deleted, other-tenant or wrong-key template with one generic error
  (`tenantDefaultTemplateUnavailable`, so ids are no oracle) and a switched-off share with
  `tenantDefaultTemplateShareDisabled` only after the key matched. It never provisions a
  tenant. `getSettings` reports `ready`, `templateUnavailable`, `shareDisabled` or
  `keyRotated` (the template's share token no longer matches `keyHash`; the page labels it
  "Key invalid", and saving the old key again is refused until the new key is entered).
- **On workspace creation** (`workspaceService.create` → `stageTenantDefaultInstall`, a
  private leaf module) the `pending` installation row is written in the creation
  transaction: no payload is read, the version is pinned by
  `templateVersionRepository.pinVersionNumber`, the installer is null with
  `installedByKind: "apiToken"` (the existing full-power, no-user actor) and
  `publisherUninstallGrant` set: the publisher sees the workspace name and can uninstall,
  as with a manual install. A suspended tenant is skipped silently;
  expected drift of the configured template (deleted, share off, rotated key) is logged and
  skipped; an operational error aborts the creation so "every new workspace gets the
  default" is never silently broken.
- **Dispatch.** The job is enqueued after the transaction commits
  (`dispatchStagedInstalls`, subpath `@chatbotx.io/business/template-install-dispatch`): by
  `workspaceService.create` for an owned transaction, and by the caller for a
  caller-owned one (`startSession`, webchat, Telegram, WhatsApp, API connects). It is
  idempotent; the installation sweep recovers a lost enqueue within minutes, so only
  latency depends on it. Any new place that creates a workspace inside its own
  transaction must call it after the commit.
- **A share link wins over the default.** "Create a new workspace" on a share page's install
  screen remembers that template for the user (`templateInstallIntentService`, Redis, 5
  minutes, one slot per user). `workspaceService.create` takes it first, so a refused creation
  ends it too; staging then installs that template in place of the default, as the creator's
  own install (`stageSharedTemplateInstall`). A link that stopped
  working falls back to the default. It also ends on an install from the share page, on a
  cancelled OAuth, when the connect reuses an existing workspace, on the home page, on any
  screen outside `/channels`, `/connect` and `/auth` (`TemplateInstallIntentGuard`), and, on
  the server, on `/channels/create` reached without `fromTemplate=1` or with a `workspaceId`. The admin
  console's creation never reads it. Browser-only: an agent creates the workspace, then installs.
- **Not on the public API.** Tenant administration is exempt from invariant 23; the
  workspace-level pieces are public (`templates.getLink` returns `templateId` and
  `templateKey`, installations carry `installSource`).

## Platform templates and publisher rights

- **Same tenant, plus the platform's.** A template installs into a workspace of its own
  tenant, or (when it belongs to the root tenant, ChatbotX cloud) into a workspace of any
  white-label tenant (`canInstallFromTenant`). A white-label tenant's template never leaves
  its tenant. A copy that crosses tenants never grants its publisher anything: the install forces it
  off and switching it on later (`templateInstallations.update`) is refused
  (`templatePublisherGrantCrossTenant`); the publisher-side uninstall stays same-tenant only.
- **Who may see and remove installs.** A publisher sees the workspace name of every install
  of their template in the same tenant and may uninstall it
  (`TemplateInstallation.publisherUninstallGrant`, on by default, no UI choice). An API caller
  can still turn it off with `templateInstallations.update`.

## Branding

`resolveTenantSettings` / `resolveTenantSettingsByDomain`
(`packages/business/src/platform/settings.ts`) merge env defaults with the tenant's
branding. The root tenant carries null branding and a suspended tenant falls back to
defaults, so platform workspaces always render defaults.

## Self sign-up

`Tenant.signupDisabled` (default `false`) lets a reseller turn off self-service
sign-up on their own domain, from the portal Branding page.

- When on, nobody can create an account on that domain by any method (email,
  magic link, social, SSO). An invitation link is **not** a bypass.
- The root tenant ignores the flag; it is governed only by `AUTH_DISABLE_SIGNUP`.
- Sub-accounts created from the portal go through the better-auth
  `user.create.before` hook. The portal (enterprise repo) passes
  `withTenant(tenantId, fn, { provisionedByOwner: true })`, which skips both this
  flag and `AUTH_DISABLE_SIGNUP`. The default plan, sub-account slot and reserved
  owner email checks still apply.
- `provisionResellerAccount` (builder flow) skips the better-auth hooks, so the
  gate never runs there.
- Existing users keep signing in.
- A suspended tenant falls back to root behaviour: `isSignUpDisabled` returns
  `false` unless the tenant is `active`.
- The gate reads `tenantService.isSignUpDisabled`, which reuses the cached
  `findById`; `upsertByOwner` busts that tag.

## Channel-visibility policy

A two-tier policy controls **which channel types a user may create** (`Tenant.hiddenChannels`,
a `ChannelType[]` column). It is a **pure UI-visibility gate — not authorization**: it only
governs whether the create UI *renders* a channel's entry point. It is never consulted by
webhook handling, outbound send, or `Inbox` itself, so a channel a user already connected
keeps working even after it is hidden. Hiding only blocks *new* creation.

### The two tiers

| Tier | Set by | Scope | Where |
|------|--------|-------|-------|
| Platform | SaaS operator | Ceiling for **every** tenant | root tenant's `hiddenChannels`, edited at `/admin/platform-channels` (superAdmin route) |
| Reseller | White-label owner | Narrows further, **only for their own users** | reseller tenant's `hiddenChannels`, edited at `/manage/platform-channels` (active-tenant-owner route) |

The two hidden sets are **unioned, never overridden** — a reseller can only narrow what the
platform already allows, never widen it. The `/manage` UI renders platform-hidden channels as
disabled + checked with a tooltip so a reseller cannot un-hide them.

### Resolution

`tenantService.resolveVisibleChannels({ tenantId })`
(`packages/business/src/enterprise/tenant/service.ts`) returns the creatable channels:

```
CREATABLE_CHANNELS
  minus root tenant's hiddenChannels
  minus tenantId's own hiddenChannels  (only for a reseller tenant that is "active")
```

A suspended reseller tenant contributes **nothing** to the hidden set — its policy is ignored
until reactivated (the `/manage` route is itself blocked for non-active tenants, so a suspended
reseller can never reach the toggles). A root-tenant workspace sees whatever the platform
allows, even when its owner is a reseller.

The `tenantId` is the **workspace's own** (`Workspace.tenantId`), never derived from its owner: a
reseller owns both white-label and platform workspaces, and their policy covers only the former.
When the workspace does not exist yet (first channel), pass the request host's tenant
(`resolveRequestTenantId`), where the new workspace will be created. This differs from platform
OAuth credentials, which are still keyed by the tenant-aware owner.

### Enforcement surfaces

- **Create picker** (`app/(no-sidebar)/channels/create/page.tsx`) — gates every create branch
  on `resolveVisibleChannels` before rendering, including the self-serve telegram/webchat ones,
  so a hidden channel's entry point never renders even via a `?channel=` deep link.
- **Settings accordion** (`.../settings/channels/layout.tsx`) — narrows the row list to visible
  channels via `resolveVisibleChannels`, **grandfathering** any channel the workspace already has
  a connected inbox for (`inboxService.distinctConnectedChannels`) so hiding never makes an
  existing connection vanish. Rows are real nested routes (`settings/channels/<channel>`)
  rendered through the route-driven accordion shell.
- **Per-channel pages** — each `settings/channels/<channel>/page.tsx` guards itself with
  `requireVisibleChannel(workspaceId, channel)`
  (`apps/builder/src/lib/workspace/require-visible-channel.ts`), which 404s hidden channels and
  returns the request-scoped `ChannelPolicy` (`ownerId`, `creatable`, `visibleChannels`) so
  credential pages reuse the same reads. The layout and every page share one
  `resolveChannelPolicy` resolution per request (string-keyed React `cache()`), so the rendered
  rows and the directly-addressable routes can never disagree. The channels index page gates the
  legacy `?channel=` deep-link redirect on the same policy, and `webchats/create/page.tsx`
  re-checks via `resolveChannelCreatable(workspaceId, channel)`.

Channels that are `manageable` but not `creatable` (currently only `smtp`) sit **outside** the
policy entirely — `resolveVisibleChannels` only ever filters `CREATABLE_CHANNELS`, so those rows
always show.

> **Design note:** because hiding is UI visibility and not access control, the underlying connect
> **actions** (e.g. `connectTelegramAction`) deliberately do **not** re-check the policy. A channel
> remains creatable by invoking its server action directly; the gate exists only to shape the UI.
> If a channel ever needs true creation-blocking, that is an authorization change (add the check to
> the action), not a visibility change.


## Feature-visibility policy

`Tenant.hiddenFeatures` (nullable `text[]`, values `ads`, `ads.meta`, `ads.google`; zod enum
`hiddenFeatures` in `packages/database/src/partials/hidden-feature.ts`) hides product features the
same way `hiddenChannels` hides channels: two tiers (root tenant = ceiling, the workspace's
*active* reseller tenant narrows), unioned by `tenantService.resolveHiddenFeatures({ tenantId })`, edited in the
"Hidden Features" card of `/admin/platform-channels` and `/manage/platform-channels`. `null` or `[]`
hides nothing. It is a UI gate, not authorization, and never stops sync, CAPI or conversions of an
already-connected account.

- `ads` hides the whole Ads section; `ads.meta` hides Overview, Ads, Click to Message Ads, Leads, the
  "Soon" pages and the Meta connection items (`adsWide`, `clickToMessage`); `ads.google` hides the
  Conversions page (Google Ads statistics) and the Google Ads connection (`googleAds`). Connections is
  listed while at least one of `ads.meta` / `ads.google` is visible. The Tools cards for Lead Ads and Click to Message Ads follow `ads.meta` (`isAdsFeatureHidden`, shared with the menu).
- The builder resolves it once per request (`resolveHiddenFeatures(workspaceId)`, from the
  workspace's tenant) for the sidebar and `requireAdsPage` (404; the
  Conversions page is guarded by it too). `listConnectionStatuses` (public and private) resolves it itself in
  the service.

## Quota enforcement

Quota is tracked in `UserQuota` rows only — there is no separate tenant-level counter table.

### Single-source design

| User type | `UserQuota` rows | Enforcement |
|-----------|-----------------|-------------|
| Root-tenant user | One row (their own) | Gated by their own row only |
| Reseller owner | One row (their own, acts as the pool) | Gated by their own pool row only |
| Sub-account | One row (their own) + owner's pool row | Gated by **both** their own row **and** the owner's pool row |

The owner's `*Used` columns aggregate the owner's **pool**: every workspace in their tenant **plus the root-tenant workspaces the owner owns** (created on the platform host). Reconcile uses `poolWorkspaceScope(ownerId, tenantId)` for contacts/workspaces/channels, `countDistinctTeamMembersForPool` for team members and `workspaceMacRepository.sumForTenant` (tenant, owner and the pool's usage month) for MAC, so one owner row covers both. Live consumption already resolves to the owner's row, so it needs no change.

A sub-account of tenant `T` may not be created with the email of `T`'s owner (`tenantOwnerEmailReserved`, 409): `assertNotTenantOwnerEmail` runs in `provisionResellerAccount` and in the better-auth `user.create.before` hook. Tenant suspend/downgrade only tears down the tenant's own workspaces (`deactivateOwnerWorkspaces({ tenantId })`); the owner's root workspaces keep running, and `reactivate` resumes only that tenant's paused connections.

### Two-level enforcement (`QuotaEnforcementService`)

`packages/business/src/quota-enforcement/service.ts` gates every resource creation:

1. **Pool check** (`ownerId`) — `userQuotaService.hasCapacity(ownerId, metric)`. Blocks if the owner's pool is full.
2. **User check** (`userId`) — `userQuotaService.hasCapacity(userId, metric)`. Blocks if the sub-account's own limit is reached.
3. **Consume** — `userQuotaService.consume(ownerId, ...)` (always) + `userQuotaService.consume(userId, ...)` (sub-accounts only).

A reseller acting on their own behalf only passes check 1 (their row IS the pool).
A root-tenant user only passes check 2 (no pool).

### Write-through counters

Every `consume` and `incrementBy` call on `UserQuotaService` is write-through: it updates the Redis live counter **and** the DB `*Used` column in the same call (via `LiveCounterStore.consume`). This keeps the usage display (Redis-read) and the capacity gate (DB-read) in lockstep without waiting for the scheduled reconcile.

### Scheduled reconcile (`syncUserQuota`)

`apps/worker/src/schedule/handlers/sync-user-quota.ts` runs on every `QUOTA_SYNC_INTERVAL_SECONDS` tick. It:

1. Scans Redis for `user-quota-live:*` keys (active users with live counters).
2. Unions in all active reseller owner IDs from `tenantService.listActiveOwnerIds()` so cold owners (no Redis key yet) are always included.
3. For each user ID:
   - **Reseller owner with active tenant** → calls `userQuotaService.reconcileOwnerPoolUsage(ownerId, tenantId)`: runs five parallel `COUNT(*)`/`SUM` queries scoped to the owner's pool (`poolWorkspaceScope`: the tenant plus the owner's root workspaces) and writes the authoritative current counts to both the `UserQuota` row and the Redis live hash.
   - **Everyone else** → runs per-owner self-count queries scoped to `workspaceModel.ownerId` and writes the same columns.

Capacity counts are written directly (not `GREATEST`), so a reconcile tick self-heals drift and resource deletion frees capacity.

### MAC billing ledger

MAC is different: `WorkspaceMac` is an owner-keyed, period-scoped billing ledger. MAC is incremented with the monthly-contact presence insert and retained after a workspace is deleted; reconciliation sums that retained rollup and raises `UserQuota.macUsed` with `GREATEST`. Deleting contacts or a workspace therefore never reduces billed MAC during a period. `syncUserQuota` restarts MAC and monthly bot messages each usage month, for users and reseller pools; a sub-account's activity is also written under the pool's month (see `docs/mac-counting.md`, "Usage month, ledger key and reset").

Workspace deletion records retain the workspace name, owner/requester email, membership and channel summaries, and billing rollups for billing-dispute and legal-claims evidence. They are retained outside Workspace cascades and are not exposed through workspace API tokens.

Reconcile remains a **backstop** for capacity counters. `contacts` release synchronously
when `contactService.delete()` removes a contact, and `channels` release synchronously when
`inboxService.disconnect()` disconnects a channel — both call the existing
`quotaEnforcementService.release`/`releaseBy` (pool-aware, floor-at-zero) right at the delete/disconnect
call site, best-effort (`.catch()` + log, never blocking the delete). A workspace hard-delete
(`workspaceService.purgeDueScheduled`) reconciles capacity for the affected owner immediately after the
batch delete. The scheduled reconcile remains the authority for races, failures in the synchronous
release, and other drift.

The private `quota-worker` remains the authority for plan limits and billing periods; this repository
owns the monthly usage reset. It also owns the runtime trial-expiry lifecycle: an expired cloud trial enters a blocked, read/delete-only
state. Blocked owners cannot process new workspace work or send messages, while existing data remains
available for export or deletion.

`UserQuota.channelsTornDownAt` records when an expired trial's channel integrations were disconnected.
The hourly `unsubscribeExpiredTrials` schedule performs that teardown after the seven-day grace period
and is idempotent. `Workspace.scheduledDeletionAt` marks a soft-deleted workspace's grace deadline;
the hourly `purgeWorkspaces` schedule hard-deletes workspaces after that deadline and disconnects all
integrations. Both schedules use a distributed lock because worker replicas do not provide singleton
cron execution. Workspace-scoped workers and inbound webhook processing use `withBlockedOwnerGuard`
and safely acknowledge blocked work without retrying it; system, quota, and tenancy jobs are excluded.

### Key files

| Path | Role |
|------|------|
| `packages/business/src/user-quota/service.ts` | `UserQuotaService` — all quota reads/writes/reconcile |
| `packages/business/src/quota-enforcement/service.ts` | Two-level gate (pool + user), live-counter helpers |
| `packages/business/src/quota-shared/live-counter-store.ts` | `LiveCounterStore` — Redis HINCRBY + DB upsert + cache bust |
| `apps/worker/src/schedule/handlers/sync-user-quota.ts` | Scheduled reconcile walker |
| `apps/worker/src/schedule/handlers/purge-workspaces.ts` | Hourly disconnect-first soft-delete purge |
| `apps/worker/src/schedule/handlers/unsubscribe-expired-trials.ts` | Trial+7d one-shot channel teardown |

### Expired workspace lifecycle

Cloud trial expiry is a degraded access state, not a redirect or hard block:
the workspace remains read/delete-only and shows a persistent expired banner.
Create actions use the normal trial-gated client; delete, disconnect, and cancel
actions use `workspaceActionClientAllowExpired` so cleanup remains possible.

When a user schedules deletion, `Workspace.scheduledDeletionAt` is set to now
plus 24 hours. The row stays live during that grace window, then the hourly
`purgeWorkspaces` handler disconnects integrations before hard-deleting the
workspace and its cascading children. **Disconnect comes first because provider
webhooks must be deregistered while the integration credentials still exist in
the database.**

Independently, `unsubscribeExpiredTrials` tears down channels once a trial has
been expired for seven days. `UserQuota.channelsTornDownAt` is the one-shot
marker, making retries safe and preventing repeated provider disconnects.

## MCP OAuth

A reseller domain is its own MCP OAuth issuer and resource (`<domain>/mcp`),
served by a per-domain better-auth instance. Tokens carry the issuing tenant;
`resolvePrincipal` and the consent screen only allow workspaces of that
tenant, and a disabled domain or suspended tenant rejects its tokens at once.
Details: `docs/mcp-oauth.md#white-label-domains`.

### First verification of an account

Anyone can sign up with another person's address, so the first proof of the mailbox
(`/verify-email`, magic link, password reset, social claim) removes earlier access
before the account becomes verified, and fails closed: sessions, OAuth grants, mobile
refresh tokens, pending mobile codes, push devices and linked social accounts.
Account API tokens go only for root-tenant users, because a reseller mints them for a
sub-account before it verifies. Workspace API tokens stay, as does the sign-up password
on `/verify-email` and password reset. A mobile access JWT runs out by itself, and the
session cookie cache can outlive a removed session by up to 5 minutes. A generic OIDC
provider that does not attest the email cannot be linked again without
`AUTH_OAUTH_TRUST_EMAIL`.

## Residual security considerations

- **Magic-link / verification tokens are not tenant-scoped.** The `Verification`
  row better-auth writes carries no `tenantId`, so a token issued under one tenant
  and replayed (host rewritten) against another tenant's domain verifies under that
  other tenant. The send path (`server.ts` `magicLink`) only gates whether a link
  is *sent*. A full fix needs a tenant-scoped verification lookup, which better-auth
  does not expose as a hook today; practical exploitation requires intercepting the
  victim's email. Tracked inline at the `magicLink` config.
- **OAuth `state` is not HMAC-signed.** Integrity for the social and integration
  callback relay rests on the origin allowlist (`oauth-referer.ts`) plus the
  `workspace.ownerId === userId` ownership check. Signing `state` is possible future
  hardening.

## Known gap

`tenantService.provisionForOwner` (`packages/business/src/enterprise/tenant/service.ts`)
is idempotent and race-safe but **not yet wired into any onboarding flow** — no path
auto-creates a reseller `Tenant` today. Wiring reseller onboarding is a follow-up.
