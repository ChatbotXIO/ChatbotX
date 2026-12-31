# Enterprise licensing

How the **enterprise** edition of ChatbotX is unlocked and verified.

- **Model:** license verification is fully offline against a public key baked
  into the app. Connected deployments can optionally fetch a renewed token;
  air-gapped installations disable that refresh and remain fully offline.
- **Audience:** operators self-hosting the enterprise edition.
- **License creation (signing) lives in the private `../aha.chat-enterprise`
  repo** and is never shipped here.
- **Core module:** `packages/business/src/enterprise/license/`.

## Which license covers which code

The root [`LICENSE`](../LICENSE) is authoritative.

| Code | License |
| ---- | ------- |
| `apps/builder/src/enterprise/`, `packages/business/src/enterprise/` | ChatbotX Commercial License |
| `packages/database/`, including its `enterprise` schema and relations directories and its SQL migrations | MIT |
| `apps/builder/src/app/**/(enterprise)/` route groups | MIT (the name is not a license boundary) |
| Everything else in this repository | MIT; third-party components keep their original license |

Versions of `packages/business/src/enterprise/` published before the root
`LICENSE` listed it remain available under the license they were published with.

Community Edition uses commercial code under the **Community Edition
Exception** in the
[Commercial License](../apps/builder/src/enterprise/LICENSE): it may be run and
modified, including in production, for your own organization without a
subscription, and published as a source code fork with all license files intact.

Each commercial directory carries the same full license text in `LICENSE`, or in
`LICENSE.txt` where a `license/` directory would collide with that name on a
case-insensitive filesystem. `pnpm lint` runs `check:license-scope`, which fails
when the root list and these files disagree, or when a new `enterprise`
directory outside `packages/database` is not listed.

## Why a signed license

The only edition signal is `NEXT_PUBLIC_EDITION` (`community | enterprise |
cloud`) — a client-exposed env var with no verification. Anyone could set
`NEXT_PUBLIC_EDITION=enterprise` and unlock enterprise features for free.

The enterprise edition is installed on customer-owned, often near-air-gapped
servers, so the gate must verify **fully offline** and be **tamper-proof** in an
codebase whose source is public. The answer is an **Ed25519-signed JWS token**:

- The **vendor** signs a payload (features, limits, customer, expiry) with a
  private key held only in `../aha.chat-enterprise`.
- The **app** ships the matching **public key in source** and verifies the token
  offline with [`jose`](https://github.com/panva/jose). A public key can only
  *verify* — it can never sign or forge a license — so committing it is safe.
- **Upgrades need no redeploy** — the vendor re-issues a token with a new
  payload. Connected deployments fetch and persist it hourly; air-gapped
  operators replace `LICENSE_KEY` and restart.
- **An enterprise deployment may start without one** and be
  [activated with a redemption code](#activate-with-a-code).

This keeps verification offline and the private signing key in internal
systems.

## The model: edition sets the ceiling, license unlocks within it

| Edition      | Entitled?                                                             |
| ------------ | -------------------------------------------------------------------- |
| `cloud`      | Always (billing-driven; pool limits from the token are not applied).                            |
| `community`  | Never.                                                               |
| `enterprise` | **Only with a valid, signature-verified license.** A license still unlocks everything for 14 days after `exp` (a "grace" state); past that it degrades to community. Individual features additionally require their flag in the token's `features[]`. |

The server-side seam is `packages/business/src/user/entitlements.ts`:

```ts
export const hasEnterpriseFeatures = async (): Promise<boolean> => {
  if (!(isCloud() || isEnterprise())) return false
  const license = await getLicenseStatus()
  return isLicenseEntitled(license.state) // state is "valid" or "grace"
}
```

On a missing, invalid, or lapsed (past the grace window) license the app
**degrades to the community feature set** — it never crashes and never
destroys data.

> The client-side `hasEnterpriseFeatures` in `apps/builder/src/env.ts` is an
> **edition-only, cosmetic** check (it hides sidebar items). It is *not* a
> security boundary — a client can neither read `LICENSE_KEY` nor run the crypto
> check. Real enforcement is always the server-side seam above.

## License configuration

| Env var (server-only) | Holds |
| --------------------- | ----- |
| `LICENSE_KEY` | The signed compact JWS token issued by the vendor. It anchors the deployment identity. Required on cloud; optional on enterprise ([activate with a code](#activate-with-a-code) instead). |
| `LICENSE_REFRESH_URL` | Vendor renewal endpoint. Defaults to `https://chatbotx.io/api/licenses/refresh`. Must end in `/refresh`: the self-serve actions (`top-up-session`, `redeem`) are its siblings, and any other URL fails env validation. |
| `LICENSE_REFRESH_ENABLED` | Enables the hourly renewal request. Set to `false` for air-gapped installations. |

The public verification key is **baked into the source**
(`packages/business/src/enterprise/license/public-keys.ts`) — the customer does
**not** provide it. `LICENSE_KEY` is declared in `packages/business/src/keys.ts`
and `apps/builder/src/env.ts`, is not prefixed `NEXT_PUBLIC_`, and never reaches
the client.

`LICENSE_PUBLIC_KEYS` is a `Record<kid, PEM>` so multiple public keys can coexist
for **key rotation** — each license's JWS header carries a `kid` that selects
which public key verifies it. Old licenses keep working under their original
`kid` while new ones are signed with a fresh key.

The database `License` table stores the latest vendor-issued token and its
`expiresAt`. It is written by the refresh, a pasted token, a redeemed code and
code activation.

The **anchor token** is what identifies the deployment to the vendor
(`resolveAnchorToken()`): `LICENSE_KEY` when set, otherwise (enterprise only)
the `License` row of the license named by the instance setting
`license.anchorLicenseId`.

## Token shape

Compact JWS, header `{ alg: "EdDSA", kid, typ: "JWT" }`. Payload
(`packages/business/src/enterprise/license/schema.ts`):

| Claim          | Meaning                                                          |
| -------------- | -------------------------------------------------------------- |
| `sub`          | Customer id (JWT subject).                                       |
| `iss`          | Must equal `https://chatbotx.io/licenses` (`LICENSE_ISSUER`).    |
| `iat` / `exp`  | Issued-at / expiry (unix seconds). Required.                     |
| `nbf`          | Optional not-before.                                             |
| `customerName` | Human-readable customer name.                                    |
| `licenseId`    | Vendor's internal license id.                                    |
| `tier`         | `"enterprise"` or `"cloud"`.                                     |
| `features`     | Subset of `sso`, `customBranding`, `customDomain`, `auditLog`, `prioritySupport`, `billing`. |
| `limits`       | `maxWorkspaces`, `maxSeats`, `maxChannels` — positive int or `null` (unlimited). |

Verification (`service.ts`) rejects non-`EdDSA` algorithms *before* verifying
(algorithm-confusion guard), rejects unknown `kid`s, enforces `iss`/`exp`/`nbf`
via `jose`, and validates the payload shape with zod. An **expired** token still
surfaces its claims — state `"grace"` for the first 14 days past `exp`, then
`"expired"` — so operators can see what lapsed.

**Tier must match the running edition.** `NEXT_PUBLIC_EDITION=cloud` deployments
only accept `tier: "cloud"` licenses; `NEXT_PUBLIC_EDITION=enterprise` deployments
only accept `tier: "enterprise"`. A mismatched tier makes the license `"invalid"`
(not merely a warning) — this applies to expired tokens too, so a wrong-tier
expired license reports `"invalid"` rather than `"expired"`. Community edition
never verifies a license, so this rule doesn't apply there.

> `LICENSE_ISSUER` in `public-keys.ts` must exactly match the `iss` claim set by
> the signer in `../aha.chat-enterprise`, or every token fails verification.

## Resolution cache and renewals

`loadLicense()` caches a resolved status for 60 seconds. Without `LICENSE_KEY`
it verifies the activated anchor's stored token (or reports `missing`). With it,
on each refresh after the TTL, it verifies `LICENSE_KEY`, reads the stored token for the same
`licenseId`, and selects the newer usable token:

1. a higher-ranked state wins (`valid` > `grace` > `expired` > `invalid`/`missing`);
2. otherwise, later `iat` wins;
3. a later `exp` breaks an `iat` tie.

The hourly `refreshLicense` schedule POSTs the anchor token,
license id, and edition to `LICENSE_REFRESH_URL`, plus, on the enterprise
edition, the `installationId` and the reported `usage` (see
[Reported usage](#reported-usage)). It verifies the returned token before
storing it, and accepts plan changes that retain the same expiry when their
issuance time is newer. Failed refreshes keep the last usable token.

Every token write (the refresh, a pasted token, a redeemed code) goes through
`storeLicenseTokenIfNewer`: under the `license:store` Redis lock it re-reads
the stored token and stores the candidate only when it is newer, so a slow
writer comparing against the 60-second cache can never replace a newer token
with an older one.
Set `LICENSE_REFRESH_ENABLED=false` to disable this request in air-gapped
installations.

Accessors:

- `getLicenseStatus()` / `getLicense()` — the full `LicenseStatus`.
- `hasFeature(flag)` — `true` when the license is `"valid"` or `"grace"` **and**
  lists the flag.
- `getLimit(key)` — the numeric limit (`null` = unlimited) when `"valid"` or
  `"grace"`.

## Issuing a license (vendor)

License **creation** — keypair generation and token signing — lives in the
private `../aha.chat-enterprise` repo and is intentionally **not** part of this
(community) codebase. That repo holds the private signing key and produces the
compact token the customer pastes into `LICENSE_KEY`.

When the private repo generates its keypair, its **public** key must be added to
`LICENSE_PUBLIC_KEYS` in `packages/business/src/enterprise/license/public-keys.ts`
(replacing the placeholder), and its signer's `iss` must equal `LICENSE_ISSUER`.

## Installing a license (customer)

Set the bootstrap license and restart:

```dotenv
NEXT_PUBLIC_EDITION=enterprise
LICENSE_KEY=eyJhbGciOiJFZERTQS1...
```

Connected deployments then receive verified renewals without another restart.
For an air-gapped installation, also set:

```dotenv
LICENSE_REFRESH_ENABLED=false
```

### Activate with a code

An enterprise deployment with no `LICENSE_KEY` starts with the community feature
set and logs a warning. (A `LICENSE_KEY` that does not verify still stops the
server, and the cloud edition still requires one.)

1. Sign in as a platform super admin and open `/admin/license`.
2. Add your redemption codes (type each one and choose **Add code**; up to 20)
   and choose **Activate**. The lowest tier needs several codes together, so a
   short list is refused and the card shows how many are required.

The deployment sends the codes, its installation id and the admin's email and
name to `LICENSE_REFRESH_URL`'s sibling `/activate`, stores the returned token as
its license anchor and turns enterprise features on without a restart (other
processes follow within the 60-second cache). From then on the hourly refresh,
"Redeem code" (more codes raise the tier), "Buy more" and pasting a token work as
they do with `LICENSE_KEY`.

- The **License** item stays in the **Administration** menu with no or an
  expired license; the other Administration items need an entitled license.
- Only the first activation wins (activations are serialized under the
  `license:activate` lock). To move the deployment to another license, set
  `LICENSE_KEY`: it always takes precedence over the activated anchor.
- Activation is all-or-nothing: one invalid or already-used code refuses the
  whole list and spends none of them.
- A retry of the same codes from the same installation returns the same license,
  so a lost response does not spend the codes.
- Once the vendor has accepted the codes, a failure to save the license here is
  shown with the license id (`status: "activated", stored: false`), never as a
  failed activation.
- A revoked license refuses activation with `license_revoked`.
- Activation needs the refresh channel, so it is not available with
  `LICENSE_REFRESH_ENABLED=false`.
- The anchor lives in the database: restoring a database restores the license.

#### Recovering an activated license

The anchor names the license even when its stored token is missing or no longer
verifies. `/admin/license` then reports **Invalid** (the server still starts) and
suggests setting `LICENSE_KEY`. Meanwhile the hourly refresh and "Check for
license update" still ask for the anchored license when a token is stored,
pasting a token of that license works, and activating again from this
installation is allowed.

## Enforcing features and limits

The edition+license gate (`hasEnterpriseFeatures()`) is live — e.g. the
`/admin/(enterprise)` route group and platform `customCSS`/`customJS` in
`packages/business/src/platform/settings.ts` are already behind it.

Platform-admin authorization uses persisted `PlatformAdmin` rows in every
edition. `PLATFORM_ADMIN_EMAIL` is only a one-time root-tenant provisioning
input; startup or matching user creation records the first row, and deleting
that row remains effective after restart. Managing additional platform
administrators remains an enterprise/cloud capability.
`SUPPORT_ACCESS_REQUIRE_CONSENT` defaults to `true`; its `false` value takes
effect only after `hasEnterpriseFeatures()` validates the license, so it
cannot weaken community installations.

### Per-feature gates

On top of the base gate, three features are gated on their own flag in the
token's `features[]`, through `hasLicenseFeature(feature)` /
`assertLicenseFeature(feature)` (`packages/business/src/user/entitlements.ts`;
false outside cloud/enterprise and for `expired`, `missing`, `invalid`):

| Feature | What it gates |
|---|---|
| `sso` | The generic OAuth (OIDC) sign-in button and its `/api/auth` routes (404 without it). Email/password sign-in is never gated, so platform admins can always sign in. Existing SSO sessions live until they expire. |
| `customBranding` | Tenant branding (name, logos, favicon, theme, custom JS/CSS) and email templates in `resolveTenantSettings*`; the `/admin/branding` and `/admin/email-templates` pages and their actions. |
| `auditLog` | Workspace and platform audit-log pages and queries, and the "Admin activity logs" link. |

A page whose feature is missing renders not-found (`requireLicenseFeature` in
`apps/builder/src/lib/license/`), like the `(enterprise)` route groups; the
query or action underneath still throws `enterpriseFeatureRequired` (403) when
called directly. The admin layouts, `/admin/smtp`, platform admins and admin
workspaces stay on the base gate (SMTP carries password-reset mail and has no
matching feature).

Before shipping a build with these gates, run
`pnpm --filter @chatbotx.io/licensing license:feature-audit` on the vendor and
fix every reported license: a token without `sso` turns SSO off on that
deployment at the next deploy.

To gate another capability, add a server-side check at the read/creation
point (all DB access stays in services — never in `apps/`):

```ts
import { hasFeature, getLimit } from "@chatbotx.io/business"

if (!(await hasFeature("customDomain"))) {
  // omit / block the feature
}

const max = await getLimit("maxWorkspaces") // null = unlimited
if (max !== null && currentCount >= max) {
  throw /* the standard domain error from packages/business/src/errors.ts */
}
```

## Billing feature

The `billing` flag lets a self-hosted Enterprise deployment sell its own plans
to its own root-tenant users. `isBillingEnabled()`
(`packages/business/src/user/entitlements.ts`) is true on cloud, and on
`enterprise` with an entitled license (`valid`, `grace`) listing `billing`.
Everything else stays as before. The billing portal and worker that sell the
plans are separate private images; their setup is in the self-host billing
install doc that ships with them.

| Gated by `isBillingEnabled()` | Where |
|---|---|
| Default-plan provisioning, bootstrap plan, default-plan overlay | `billingService.provisionDefaultPlan`, `userQuotaService.ensureBootstrapPlan` / `applyDefaultPlan` |
| Sign-up entitlement publish | `onUserCreated` |
| Workspace block state and expired-plan refusal | `resolveWorkspaceBlockState`, `checkWorkspaceOwnerAccess`, `withBlockedOwnerGuard` |
| Broadcast plan policy | `broadcastPlanPolicyService.resolveForWorkspace` |
| Billing closure on account deletion | `userService` (closure request and purge gate) |
| Expired-trial teardown | `unsubscribeExpiredTrials`, checked on every run |
| Plan, usage, expired banner and "Upgrade plan" in the builder | server pages; client components through `BillingEnabledProvider` |

Reseller features (tenants, sub-accounts, `/manage`, `reconcileTenants`) stay
cloud-only. The `syncUserQuota` and `unsubscribeExpiredTrials` schedulers are
registered on every `enterprise` worker, so a license gaining or losing
`billing` needs no restart.

The builder forwards `/portal/*`, `/pricing`, `/checkout/*`,
`/api/checkout/*`, `/api/top-ups/*`, `/api/billing/webhook` and
`/api/billing/custom/*` to `PORTAL_INTERNAL_URL` when it is set.

The license is checked before the plan for every metric: a customer's plan
never raises a deployment cap.

**Losing `billing` does not unwind state.** The gates close again, but stored
`UserQuota` rows keep enforcing their limits under the license ceiling.

## Accepted tradeoffs

- **Clock trust.** Offline `exp` relies on the server clock; a customer could
  roll it back. Acceptable for an explicitly offline/air-gapped model — the
  signature makes `features`/`limits`/`exp` unforgeable, so only date
  manipulation is possible (low value). `nbf` guards pre-dating.
- **14-day grace, not a hard cutoff.** An expired enterprise license keeps full
  entitlement for `LICENSE_GRACE_PERIOD_DAYS` (7) past its `exp` (state
  `"grace"`); only after that window does the deployment degrade to the
  community feature set. The window is a source constant, not an env var —
  an operator-tunable grace length would be an unbounded free-enterprise
  switch in public source code — and is anchored to the signed `exp` claim, not
  to "time since last successful refresh", so an unreachable vendor endpoint
  never disables a license that is still paid for. The cloud trial path has
  its own, separate degraded grace window: an expired trial workspace is
  read/delete-only with a persistent banner, and its channels are torn down
  at trial+7d.
- **No revocation.** Pure offline verification cannot revoke an issued token
  before its `exp`. If online revocation is ever needed, it would be added in
  `../aha.chat-enterprise` as an optional online check layered on top — the
  offline signature verify remains the floor.

## Resource limits (deployment pool)

Enterprise tokens may carry deployment-wide caps. All fields are optional, so
older tokens keep verifying and an absent limit means unlimited.

| Claim            | Meaning |
| ---------------- | ------- |
| `limits.maxWorkspaces` / `maxChannels` / `maxSeats` | Resource caps, hard at 100 %. |
| `limits.maxMonthlyActiveContacts` / `maxBotMessages` / `maxMonthlyBotMessages` | Usage caps, warn at 80 %, hard-block at 110 % by default. |
| `limitPolicies`  | Per-key `{ warnAtPercent, hardAtPercent }` (`0 < warn ≤ 100 ≤ hard ≤ 200`); defaults when absent. |
| `licenseEndsAt`  | Contract end. `exp` is only the token lifetime. |
| `delivery`       | `online` (30-day tokens renewed by the hourly refresh) or `offline` (token `exp` = contract end). |

The vendor signs **effective** limits (tier base plus active top-ups/codes);
there is no grant ledger in the token. Online tokens are short-lived
(`exp = min(licenseEndsAt, now + 30 days)`), so disabling refresh loses purchased
capacity within about 30 days plus the 14-day grace. A `licenseId` stays stable
across renewals, top-ups and redemptions; only `iat` advances.

**Threat model: honest customer + contract + true-up.** Enforcement lives in source
shipped to the customer and can be patched out; it keeps honest customers within what they bought
and makes overage visible. `installationId` is telemetry for true-up, not DRM.
An expired license (past grace) falls back to the community feature set with no
pool limits and no destructive changes.

### Where the pool lives

Deployment usage is stored on one `DeploymentQuota` row (`id = "deployment"`),
created at startup on the enterprise edition only. The row has **no limit
columns**: limits are read from the signed token on every check and overlaid
(gate = hard ceiling), so editing the row or its Redis cache cannot raise a
limit. MAC and bot-message counters are Redis-only between syncs; workspaces,
channels and seats write through to the row. The `sync-deployment-quota` job
re-grounds the row from its source tables and ledgers and rolls the UTC month.
Enforcement treats the row as the widest quota level (deployment → tenant pool
→ user) through `deploymentQuotaService`; no `User` row represents it.

### Expiry: limits are shown, not enforced

An **expired** license (past grace) behaves like no license: enterprise
features are off and **no limit is enforced**, the same as a `missing` or
`invalid` one. Blocking MAC or bot messages after expiry would stop a
customer's production bot, and removing the license would lift the cap
anyway. `/admin/license` still shows the expired token's limits next to current
usage, marked "Not enforced: license expired", and the sync job sends no limit
warnings for them.

### Notices for platform admins

`getLicenseNotices()` (`packages/business/src/enterprise/license/notices.ts`,
enterprise only) selects what a platform admin should act on:

| Notice | When |
|---|---|
| `expiring` | A `valid` license 30, 14 or 7 days (or fewer) before `licenseEndsAt`; the text says SSO sign-in stops when grace ends. |
| `grace` | State `grace`; the text gives the date enterprise features, SSO included, stop. |
| `expired` | State `expired`. |
| `refreshFailing` | An online license whose last refresh failed and whose last success (or, if none, the token's issue time) is 24 h old or more. |
| `limitWarn` / `limitBlocked` | An enforced limit row with health `warn` / `blocked`. |

They show as a banner at the top of `/admin` (platform admins only; a failure
to load them shows no banner). Each is also emailed once to every platform
super-admin: the refresh job sends `expiring`, `grace`, `expired` and
`refreshFailing`, the deployment-quota sync sends the limit notices. The
notice's `dedupeKey` (kind, license, threshold or UTC month) plus the recipient
is claimed with Redis `SET NX` (40 days); a failed send releases it and retries
on the next run, and a Redis flush repeats at most one email. Mail is skipped
when neither the platform SMTP override nor an explicit `SMTP_SERVER` is set.
The last refresh outcome keeps `lastSuccessAt` across failures for the
`refreshFailing` check.

### Reported usage

Each sync records the current license's usage for the UTC month in
`DeploymentUsagePeriod`, keyed `(licenseId, periodStart)`: peaks of workspaces,
channels and seats, MAC and monthly bot messages, and the lifetime bot-message
total. A figure never decreases (`GREATEST` on upsert). When the month changes,
the closing month is recorded from the MAC and bot-message **ledgers** for that
month (not from the live counters, which may already hold new-month usage), so
a sync that runs late still attributes usage to the right month. Rows are never
deleted.

The last 13 months travel to the vendor as `usage.periods` in every hourly
refresh request and in the offline usage export (`/admin/license` → Export
usage). This is **reported usage** from the customer's own deployment, not a
billing ledger.

### Self-serve top-ups and codes

On an online license, `/admin/license` redeems license codes and, under **Buy
more**, lists the vendor's capacity packs and starts a hosted checkout for one.
A pack may carry `paymentMethod`, a ready-made label ("Stripe", "PayPal" or a
Custom provider's display name), shown as "via {method}"; a vendor server that
omits it changes nothing else. The vendor's answers are
parsed with the schemas in `schema.ts` (`licensePacksResponseSchema`,
`licenseTopUpSessionResponseSchema`, `licenseRedeemResponseSchema`), which the
vendor also builds its responses from. After paying, the admin returns to the
deployment's `/admin/license` page when the deployment is served over https (or
on localhost). A plain-http deployment is sent to a vendor-hosted page instead,
which says the pack applies on the next hourly refresh or on "Check for license
update".

### Known gaps

- **Deployment MAC under non-calendar owner periods.** A new contact is written
  to the MAC ledger under its owner's own billing period when the owner has a
  `UserQuota` period, and the deployment sums the ledger by UTC month. An owner
  whose period does not start on the 1st is therefore under-counted at the
  deployment level (fail-open). With the `billing` feature this is the normal
  case, not an edge: every signed-up owner gets a `UserQuota` period anchored
  at sign-up. Monthly bot messages are affected the same way. The fix is a
  UTC-month deployment ledger, tracked as a follow-up.
