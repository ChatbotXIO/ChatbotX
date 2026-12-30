# Workspace API tokens

This document is for developers adding or changing workspace-token (public
API) surfaces. Workspace API tokens are bearer credentials, so their storage,
lookup, and scoping rules are security boundaries.


For MCP OAuth 2.1 access-token behavior and workspace selection, see
[MCP OAuth 2.1](../mcp-oauth.md).
## Token model

Tokens live in the `WorkspaceApiToken` table
(`packages/database/src/schema/workspace-api-token.ts`). A workspace may hold
several named tokens, capped at `MAX_WORKSPACE_API_TOKENS` (10) — the cap is
enforced inside a transaction under a per-workspace `pg_advisory_xact_lock`
(`workspaceApiTokenRepository.lockWorkspaceTokens`) so concurrent creates
cannot race past it.

Only a SHA-256 digest of the token is persisted (`tokenHash`, unique). The
plaintext is shown exactly once, at creation time. `tokenPrefix` stores the
first 12 characters for display; legacy rows minted before the column existed
have `tokenPrefix: null` and are verified by hash lookup only. New tokens are
minted as `cbx_ws_<random>` by `generateWorkspaceToken()` from
`@chatbotx.io/business/workspace-api-token/credentials` — the single sanctioned
source of bearer-credential material (CSPRNG; never `Math.random()`-backed
helpers). `hashToken()` in the same module is the single hashing
implementation for all API bearer tokens, so generation and verification can
never drift.

Each token carries two orthogonal authorization axes:

| Axis | Values | Enforced where |
| --- | --- | --- |
| `permission` | `full`, `read_only` | `workspaceTokenAuthMidddleware` — a `read_only` token may only use GET/HEAD; DELETE is denied. |
| `scopes` | `null` or an array of resource areas | `requireTokenScope` middleware, composed per-endpoint by `workspaceTokenAuthAPIForScope`. |

`scopes: null` means unrestricted ("All scopes") — every legacy row and every
default row. A non-null array is an explicit allow-list, frozen at creation:
a token scoped to `["contacts"]` is denied every route outside that scope,
including scopes that ship later (only `null` tokens gain future scopes
automatically). Scope values are defined by the `workspaceApiTokenScopes` zod
enum in `packages/database/src/partials/workspace-api-token.ts` and stored as
plain `text[]`, so adding a scope is an enum change, never a migration.

The `analytics` scope covers both `/v1/error-logs`
(`apps/builder/src/features/error-logs/api/public.ts`) and, as of the public
analytics router, every `/v1/analytics/*` route
(`apps/builder/src/features/analytics/api/public.ts`), including
`analytics.agentResponseSeries` (`GET /v1/analytics/agent-response-series`,
per-agent daily reply-time averages) and the response-time fields of
`analytics.humanAgentStats`.

The `inbox` scope also covers the Working Hours routes
(`apps/builder/src/features/working-hours/api/public.ts`, router key
`workingHours`: `GET/POST /v1/working-hours`, `GET/PATCH/DELETE
/v1/working-hours/{id}`, `PUT /v1/working-hours/{id}/members`), next to
Inbox Teams. A token without `inbox` gets 403; a `read_only` token is blocked
on the mutations. See `docs/working-hours.md`.

The Inbox translation routes
(`apps/builder/src/features/translation/api/public.ts`, router key
`translation`) split across two scopes: `GET /v1/translation/settings` takes
`settings` or `inbox` (agents read whether translation is on), while
`PUT /v1/translation/settings` and `POST /v1/translation/settings/test` need
`settings`, because they choose which AI provider receives customer chat text.
The conversation routes (`GET/PUT /v1/conversations/{conversationId}/translation`,
`POST .../translation/requests`, `POST .../translation/preview`) need `inbox`;
they run the same membership scope check as the other conversation routes. A
`read_only` token is limited to GET, so it is blocked on every other
translation route, including the POST `test`, `requests` and `preview` calls
that run the paid provider. See
`docs/inbox-translation.md`.

The `appointments` scope existed in the enum and UI registry for some time
before any endpoint used it — see "Appointments scope — endpoint-to-scope
table" below for the full surface now behind it.

## AI files search and reindex

AI file procedures use the `automation` scope. `GET aiFiles.listChunks` is
available to both `full` and `read_only` tokens; it is the safe way to inspect
stored chunks. `POST aiFiles.search` and `POST aiFiles.reindex` require a
`full` token: search creates an embedding using the workspace provider and
reindex queues extraction, chunking, and embedding work. Each is limited to
approximately 30 requests per minute per workspace (five per ten seconds).

Uploads (`aiFiles.create`) are tracked the same way: a `processingRun` with
`status = error` and `error = enqueueFailed` in a `201` response means the file
was stored but its processing job could not be queued — call
`aiFiles.reindex` with that `id`. A run with `stale = true` has had no worker
heartbeat for an hour and can be replaced by a new `aiFiles.reindex`.

`aiFiles.create` accepts files up to 25 MB (multipart uploads are capped at
about 20 MB by the request body limit, so use `url` for larger files). A `url`
is downloaded once into a private snapshot — reindex never re-fetches it — and
creating from a `url` shares the same ~30 requests per minute limit with the
builder UI. Public Google Docs, Sheets and Slides links are exported
automatically (text, XLSX with every tab, PPTX); a Google file that is not
shared publicly, a "Publish to the web" link, an unsupported file type, an
oversized file or a download over 60 seconds is refused with `400
businessError`.

After `aiFiles.reindex`, poll `aiFiles.get`. `processingRun.status` reports
the extract/chunk/enqueue run (`success` does not mean all embeddings have
finished); wait for both `processingRun.status = success` and
`processingStatus = success` before relying on search results. A coalesced
reindex response means an active run already exists and no second job was
queued.

### Testing a question and tuning chunking

`POST aiFiles.search` with `fileIds` (or `agentId`) returns, per result, the
chunk position (`chunkIndex`), the score, whether it passed the threshold
(`passedThreshold`, which follows the optional trial `similarityThreshold`) and
`agentVisible` — whether the agent's own tool would return it using only the
searched files (provider default threshold, top five; never affected by the
trial threshold). Send `expectedText` (up to 200 characters, case-insensitive,
accents matter) to get `expected.verdict` in the same call without an extra
embedding: `inTopResults`, `foundButLowRank` or `notInAnyChunk`. An answer split
across two chunks reports `notInAnyChunk`.

`aiFiles.listChunks` pages follow document order; pass `fromChunkIndex` to open
the first page at a position. `cursor` is opaque — copy `nextCursor`, never
build one.

`aiFiles.reindex` accepts `chunkingConfig` (`strategy` `auto|prose`, `chunkSize`
200–2000, `overlapSize` up to half of `chunkSize`, `tabularHeaderRow` 1–20).
Omit it to keep the stored parameters, send `null` to reset to the defaults.
The effective values are `chunkingConfig` on `aiFiles.get`. Changing them
re-embeds the whole file on the workspace's embedding key and the file is not
searchable until it finishes. Sending parameters while a run is active returns
`409 conflict` and applies nothing; without parameters the call coalesces.
Chunks stored before positions existed have `chunkIndex = null` and
`indexOutdated = true`; reindex numbers them.

## The default token and `{{api_key}}`

Exactly one row per workspace may have `isDefault = true` (partial unique
index). That row backs the `{{api_key}}` system field and is:

- minted lazily on first `{{api_key}}` resolution
  (`workspaceApiTokenService.resolveDefaultTokenPlaintext`), racing inserts
  resolved by re-select;
- the only token whose plaintext is recoverable after creation — it carries
  `encryptedToken`, an AES-GCM blob bound to its workspace via AAD
  (`workspace-api-token:<workspaceId>`) so it can never be decrypted under
  another workspace;
- always `permission: "full"`, `scopes: null`, and exempt from the token cap;
- upgraded lazily from the deprecated plaintext `Workspace.token` column for
  legacy rows (the column is read-only for this purpose and never consulted
  during auth).

A decrypt failure degrades `{{api_key}}` to `null` in message rendering
(`packages/variables/src/utils.ts`) instead of failing the whole render.

## Auth flow

`workspaceTokenAuthMidddleware` (`apps/builder/src/middlewares/workspace-token-auth.ts`
— triple-d, preserved typo) runs, in order:

1. Extract the token from `Authorization: Bearer <token>`. The `?token=`
   query param is deprecated (leaks into access logs) and only kept for
   existing integrations; its use is logged.
2. Pre-auth IP-keyed rate limit — invalid tokens never reach the
   per-workspace limiter, so this is the defense against token-guessing
   floods.
3. Hash-only lookup: `hashToken(token)` →
   `workspaceApiTokenService.findWorkspaceByTokenHash`, cached up to 300s per
   token hash and tag-invalidated on delete (revocation is normally
   near-instant; the TTL bounds Redis-failure races). Negative lookups are
   never cached.
4. Per-workspace rate limit, scheduled-deletion check (403), the
   `read_only` method gate, and — for mutations only — the owner-quota/trial
   gate (`checkWorkspaceOwnerAccess`), mirroring `workspaceActionClient`. An
   expired workspace stays readable via the public API (invariant #14).
5. The context receives a projected `RequestApiToken`
   (`id`, `workspaceId`, `permission`, `scopes`, `isDefault`) — never the full
   row, so a careless `logger.info({ apiToken })` in a handler cannot leak
   `tokenHash` or `encryptedToken`.

### Account API tokens (`cbx_acc_`)

A fourth branch of the same middleware accepts an **account** token (see
[connect-links.md](../connect-links.md)). The prefix is checked before any hash
lookup, so an account token never falls through to `WorkspaceApiToken`. It needs
`x-workspace-id` (else `WORKSPACE_SELECTION_REQUIRED`), the workspace must be
**owned** by the token's user and visible on the host's tenant, and the route
must fit the token's grants: `workspace_data` reaches everything, `connect_links`
alone reaches `/v1/connect-links*` and `/v1/connect-link-bundles*` plus
read-only connection/provider/session/token routes. The context gets a synthetic `RequestApiToken` with id
`account:<tokenId>` (never used as a workspace-token FK) and the real user.

## Adding a workspace-token endpoint

There is deliberately no unscoped `workspaceTokenAuthAPI` export. Every
endpoint must declare its resource scope:

```ts
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("broadcasts")
```

Per-feature workspace-token procedures live in
`features/<feature>/api/public.ts` (see
`apps/builder/src/features/broadcasts/api/public.ts` for the
pattern), exporting a named `<resource>PublicRouter` with CRUD-style keys
(`list`, `get`, `create`, `update`, `delete`). Register it eagerly, nested
under the resource name, in `apps/builder/src/routers/public.ts` (feeds
`/api/spec.json`); a feature with no private/session procedures is not
mounted in `apps/builder/src/routers/index.ts` at all.

Workspace-token APIs authenticate the workspace, not a member — member
permission scoping (e.g. `onlyAssignedContacts`, `emailAndPhone`) does NOT
apply. `contactService.list` (unscoped — the public API handler passes no
`scope`) and `contactService.findPublicContactOrFail` always run "unscoped":
a token sees every contact in the workspace, with full email/phone (no PII
masking), regardless of any member's `emailAndPhone`/`onlyAssignedContacts`
permission. The private path resolves a `scope` from the member's
permissions and calls the same `contactService.list` method — see
`.agents/skills/business-data-access/SKILL.md`. When a token surface returns
contacts or contact-derived data, make the intended scope explicit in the
API contract and tests.

The `contacts` scope also covers `GET /v1/channel-posts` and
`GET /v1/channel-posts/options/by-ids`. These endpoints list the workspace's
tracked-comment post catalog and resolve post labels by id. Their ids are the
only values accepted by a `contactFilter` condition whose field is
`commentedOnPost`; callers should discover ids through this catalog instead of
using a social platform's external post id.

### PUT vs. PATCH on a resource's own id

House rule, enforced by
`apps/builder/__tests__/public-spec-operations.test.ts` ("every PUT/PATCH
addressing a resource by its trailing path id matches its body's
required-ness"): **PUT replaces a resource wholesale** — every body field is
required, because omitting one would leave the resource in an undefined
state — **PATCH merges a partial change** — every body field is optional,
and an omitted field is left untouched. This only applies to a route whose
last path segment is the resource's own id/name placeholder
(`/v1/products/{id}`); a sub-resource setter (`/{id}/enabled`) or a
collection route (`/v1/bot-fields`) doesn't address "the whole resource" the
same way, and the guard skips both.

Two things the guard's `required.length` check cannot see, so a reviewer has
to check them by hand:

- **A zod `.default(...)` field is indistinguishable from a genuinely
  optional one** in the generated JSON Schema — both drop out of `required`.
  A PUT whose schema has one truly-required field and twenty defaulted ones
  passes the guard, but if the handler does a full-column overwrite (as
  opposed to only touching the fields present in the parsed body), every
  defaulted field the caller omits silently resets to its default. Before
  adding a `.default()` to a field on a PUT body, confirm the handler
  actually treats an omitted field as "leave it in its current value," not
  "have zod fill this in and treat it as an explicit write."
- **A body having a required field doesn't mean the body represents the
  whole resource.** A narrow, single-purpose mutation (e.g. a rename
  endpoint whose body is just `{name}`) can legitimately sit at the
  resource's own path and pass the guard while still not being a true
  "replace everything" PUT. That's a naming/semantics call for the route's
  author, not something the guard enforces.

### Deprecated back-compat aliases

Removing or renaming a released endpoint (path, method, or operation name)
is a breaking change for any existing API-token caller — the public surface
is under a compatibility guarantee. Instead of deleting the old route
outright, add it back as a `deprecated: true` alias that delegates to the
same handler/service call as its canonical sibling (no duplicated business
logic): see `inboxes.listChannels`,
`contacts.findByCustomField`, `contacts.setCustomFieldLegacy`,
`contacts.updateLegacy`, `ads.toggleRuleStatus`, `ads.updateRuleLegacy`,
`botFields.bulkUpdate`, `templateMessages.list`, and `broadcasts.clone` for
the pattern.

`apps/mcp-server/src/openapi-loader.ts` skips any operation with
`deprecated: true` when building MCP tools, so an alias stays callable over
REST for existing integrations while staying hidden from MCP/CLI tool
listings — new agent-facing surface stays on the canonical name only.

A method-flip alias (the old route reused the same path with a different
HTTP method, e.g. `PUT` where the canonical route is now `PATCH`) needs its
own operationId — `operationId` derives from the router key, and two
operations can't share a path+method pair under the same key. The
`<name>Legacy` suffix is the convention (`contacts.updateLegacy`,
`ads.updateRuleLegacy`).

One specific case worth calling out: `inboxes.listChannels` (`GET
/v1/channels`) returned the external/platform-side id (e.g. a TikTok
username) *as* `id`. The canonical `inboxes.list` returns the internal
inbox id as `id` and exposes that external id as `sourceId` instead — a
caller migrating off the deprecated route needs to read a different field,
not just change the URL.

## Scope notes

The full endpoint-to-scope mapping is generated, not hand-maintained here —
see `/api/spec.json` (built from `apps/builder/src/routers/public.ts`) for
the authoritative, current list, and
`apps/builder/__tests__/*-public-scope.test.ts` for the tests that enforce
each feature's scope assignment at compile/test time. The 20
`*-public-scope.test.ts` files are: `ads`, `analytics`, `appointments`,
`automation`, `broadcasts`, `channels-and-integrations`, `channels`,
`contacts`, `conversations`, `coupons`, `ecommerce` (orders, product vendors,
store settings), `email-topics`, `error-logs`, `integrations`, `media`,
`minigames`, `pipelines`, `product-categories`, `products` and `sequences`.

The `adsAdmin` scope is connection administration for Ads: `DELETE /v1/ads/reporting-connections/workspace`
(`ads.disconnectReportingConnection`, revokes and deletes the workspace's Meta Ads
connection; idempotent, `204`, allowed after the plan expires, refused for a read-only
token), `DELETE /v1/ads/tiktok-connection` (`ads.disconnectTikTokAds`, deletes the TikTok Ads
authorization and revokes its token best effort; same rules), `PATCH /v1/ads/settings`
(`ads.updateSettings`, the workspace's phone count mode) and, besides `ads`, `DELETE /v1/ads/connections/{channel}/{integrationId}`
(`requireTokenScope` takes a list and passes when the token holds any of them). The
reporting reads (`ads.getAdPerformanceReport`, `ads.getDailyPerformanceReport`, `ads.getAdConversationsReport`,
`ads.listReportingAdAccounts`, `ads.listConnectionStatuses`, `ads.getTimeReport`, `ads.getSettings`) stay on `ads`. Like every scope
it is an enum value only, never a migration; a token with `scopes: null` has it.

The `polls` scope covers the Poll Manager routes
(`apps/builder/src/features/polls/api/public.ts`, router key `polls`:
`GET/POST /v1/polls`, `GET/PATCH/DELETE /v1/polls/{id}`,
`POST /v1/polls/bulk-delete`, `GET /v1/polls/{id}/links`,
`GET /v1/polls/{id}/analytics`). A `read_only` token can list, get, fetch
links and analytics but is blocked on create, update and delete.

The `posts` scope covers post management: the managed channel posts
(`apps/builder/src/features/channel-posts/api/management-public.ts`, router
key `channelPostManagement`: `GET /v1/channel-posts/management`,
`GET/PATCH /v1/channel-posts/management/{id}`,
`POST /v1/channel-posts/management/bulk-update`, `POST /v1/channel-posts/management/{id}/refresh`, `POST /v1/channel-posts/management/refresh-metrics`, `GET /v1/channel-posts/management/authors`, `GET /v1/channel-posts/management/connections`, `GET /v1/channel-posts/management/{id}/comments`, `POST /v1/channel-posts/management/merge-view`, `POST /v1/channel-posts/management/{id}/comments/{commentId}/like`, `DELETE /v1/channel-posts/management/{id}/comments/{commentId}`, `POST /v1/channel-posts/management/export`, `GET /v1/channel-posts/management/{id}/metrics`, `POST /v1/channel-posts/sync`, `GET /v1/channel-posts/sync/status`) and post topics
(`apps/builder/src/features/post-topics/api/public.ts`, router key
`postTopics`: `GET/POST /v1/post-topics`,
`PATCH/DELETE /v1/post-topics/{id}`), post analytics (`apps/builder/src/features/post-analytics/api/public.ts`, router key `postAnalytics`: `GET /v1/post-analytics/summary`, `/timeseries`, `/top-posts`, `/best-times`) and `GET /v1/posts/{id}/metrics` (`socialPosts.getMetrics`); all read-only, so a `read_only` token can call them. `sync` and `refresh-metrics` only queue background work, and `{id}/refresh` reads one post from its channel now; a `read_only` token can read the status but not start them. Reading the status creates the sync row of an eligible inbox that has none, and the scan then runs that inbox's first history sync. The comment reads (`comments`, `merge-view`, `authors`) and `export` read only: `export` builds a CSV of up to 20,000 comments or phone numbers and consumes 1 message of the quota, so it is blocked for a `read_only` token (like the audience preview) and refused on an expired plan; `like` and `delete` act on the channel and are blocked for it. A token sees phone numbers (the same policy as the broadcast API). The older `channelPosts.list` and
`channelPosts.listSelected` stay under `contacts`. A `read_only` token can
list and get but is blocked on update, bulk update and topic writes.

The `posts` scope also covers post snippets and saved destination sets
(`apps/builder/src/features/social-post-snippets/api/public.ts`, router keys
`postSnippets` and `postTargetSets`: `GET/POST /v1/post-snippets`,
`GET/PATCH/DELETE /v1/post-snippets/{id}`, `GET/POST /v1/post-target-sets`,
`GET/PATCH/DELETE /v1/post-target-sets/{id}`) and AI writing
(`apps/builder/src/features/social-posts-ai/api/public.ts`, router key
`socialPostsAi`: `POST /v1/posts/ai/generate`). A `read_only` token can list
and get snippets and sets but is blocked on writes, and on `ai/generate`: it is a
POST that makes a paid model call with the workspace's own AI key (the integration comes from the body's `integrationId` + `model`, else the translation setting) (it is not on
the dry-run allow-list that `validate` and `preview` use).

The same `posts` scope covers the composed posts
(`apps/builder/src/features/social-posts/api/public.ts`, router key `socialPosts`:
`POST /v1/posts`, `GET /v1/posts` (filter `bucket`), `GET /v1/posts/counts`, `GET|PATCH|DELETE /v1/posts/{id}`,
`POST /v1/posts/{id}/duplicate`, `POST /v1/posts/{id}/publish`,
`POST /v1/posts/{id}/reschedule`,
`POST /v1/posts/{id}/targets/{targetId}/retry`, `POST /v1/posts/{id}/targets/{targetId}/resolve`,
`POST /v1/posts/{id}/targets/{targetId}/remove`,
`PUT|DELETE /v1/posts/{id}/recurrence`, `POST /v1/posts/{id}/recurrence/pause|resume`,
`GET /v1/posts/{id}/recurrence/occurrences`, `POST /v1/posts/{id}/recurrence/occurrences/skip|restore`, `POST /v1/posts/validate`,
`POST /v1/posts/preview`, `GET /v1/posts/content-types`). `DELETE /v1/posts/{id}`
answers 200 `{deleted, removal}`; with the query `removeFromChannels=true` it asks every
published destination to be taken down from its network instead (a worker does it;
Instagram Login and TikTok offer no delete and answer `unsupported`), which is an outward action:
refused with 402 in a workspace whose plan has expired, and blocked for a `read_only`
token like every `DELETE`. Creating, updating,
duplicating, publishing, scheduling, rescheduling (to a time, a queue slot or a new zone), retrying and resolving are refused in a workspace whose plan has expired; reads, deleting a draft, cancelling a scheduled post (`DELETE`) and unscheduling (`POST /v1/posts/{id}/unschedule`; `reschedule` is refused, `unschedule: true` included), pausing a repeating post (`POST …/recurrence/pause`) and ending its series (`DELETE …/recurrence`) stay open; setting a repeat rule, resuming, skipping and restoring runs are refused. A token creates posts with `createdVia: "api"` and
no author. `validate` and `preview` are read-only POSTs (the only row they may write is an inbox's missing publishing binding, an idempotent row derived from the inbox that `GET /v1/posts/destinations` also creates) and are exempt from the
`Idempotency-Key` header replay; `POST /v1/posts` takes its own body field
`idempotencyKey`.
Parts and first comment need no new route: `parts` and `firstComment` are fields of the `create` and `update` targets, `targets[].parts[]` is part of every read, and `retry` / `resolve` take an optional `partId`. They follow the existing rules of the `posts` scope: a `read_only` token can read them, create, update and retry are refused with 403 `trialExpired` (or `macLimitReached`) on an expired plan.

The publishing destinations are under the same scope
(`apps/builder/src/features/publish-destinations/api/public.ts`, router key
`publishDestinations`: `GET /v1/posts/destinations` (filters `providers[]`, `states[]`),
`GET /v1/posts/destinations/{id}`,
`GET|PUT /v1/posts/destinations/{id}/posting-schedule` (procedures `getPostingSlots` /
`updatePostingSlots`), `GET /v1/posts/destinations/{id}/free-slots` and
`GET /v1/posts/destinations/{id}/publishing-settings`, which reads a TikTok creator's
allowed privacy levels live and so works with a `read_only` token). A destination is a
connected Facebook Page, Instagram or Threads inbox (published with the inbox's own
token) or a TikTok login; a post target names one by `destinationId` or `inboxId`. A
`read_only` token can read the destinations, the schedule and the free times but not
set the schedule; setting it is refused in a workspace whose plan has expired. Reading
the list creates the bindings of inboxes that have none yet (idempotent).

The same `posts` scope covers the connected TikTok publishing accounts, the only
separately connected social accounts left
(`apps/builder/src/features/social-accounts/api/public.ts`, router key
`socialAccounts`: `GET /v1/social-accounts`, `GET /v1/social-accounts/{id}`,
`POST /v1/social-accounts/{id}/verify`,
`POST /v1/social-accounts/{id}/sync-destinations`, `DELETE /v1/social-accounts/{id}`). No response carries a
token. `verify` and `sync-destinations` call the platform and can move an
account to `needsReauth`, so a `read_only` token cannot call them. `DELETE` removes the
stored tokens of a TikTok login; the web page limits it to a workspace super admin, a
token has no role, so the `posts` scope (and not `read_only`, like every `DELETE`) is what allows it.
Connecting a TikTok account, and reconnecting an inbox so it can publish, are
session-only on purpose: each is a browser redirect through the network's login
dialog (the OAuth step is on invariant 23's exempt list). Tokens
with an explicit scope list must be edited to add it; tokens with
`scopes: null` get it automatically. The scope assignment is pinned in
`apps/builder/__tests__/channel-post-management-api.test.ts`.

What follows are the scope-assignment decisions and gotchas that aren't
derivable from the code or those tests — read before adding or reassigning
an endpoint's scope.

- **Pipelines** — scope `pipelines`. A workspace token is governed by its
  scope, not by per-pipeline member grants (those only limit signed-in
  members), so a `pipelines` token can read and manage every pipeline,
  including `setMember`. Attachments reference media-library files:
  uploading one (`mediaLibrary.createUploadUrl` → `mediaLibrary.createFile`)
  needs the `media` scope as well. `GET /v1/contacts/{identifier}/pipeline-items`
  lives under the contacts path but is a `pipelines` operation. Changes made
  through a token are attributed to the token (`actorKind: workspaceToken`).
- **Templates** — scope `templates`. Covers `/v1/templates*` (create, update, delete, share link, rotate, analytics, `installers` — who installed it, by opaque reference, with the workspace name shown only when the installer allowed it — and publisher-side uninstall), `/v1/template-previews/{id}` (the path id is a share token) and `/v1/template-installations*` (install — an already installed template is updated in place unless `allowDuplicate` —, retry, status, resources, `update` for auto-update and the publisher-uninstall consent, `sync` and its history, `restoreBackup`, and `uninstall` with its preview). A token acts with its own power: a `full` token may use every template category, a `read_only` token only reads (including the uninstall previews). An install made through a token has no installing user (`installedBy` is null); the worker therefore skips the per-user permission re-check that member installs get. Installs reach only workspaces of the template's tenant. `flows.export` stays under `automation`.
- **Contacts** — Contacts' public surface is split by concern across
  submodules — some in `features/contacts/api/public/` (`crud.ts`,
  `tags.ts`, `custom-fields.ts`, `bulk.ts`, `export.ts`,
  `refresh-profile.ts`, `messages.ts`), some in their own owning feature's
  `api/public.ts` (`contact-notes`, `contact-sequences`, `contact-inboxes`,
  `contact-filter`, `import`) that `features/contacts/api/public.ts`
  composes in alongside its own submodules, and `contact-scan` and
  `contact-sync` — the two submodules composed directly into
  `apps/builder/src/routers/public.ts` under their own `contactScans` and
  `contactSyncs` top-level keys instead of through
  `features/contacts/api/public.ts`. `contactSyncs.*`
  (`/v1/contact-syncs*`: sources, schema, mappings, create, get, list,
  availability, cancel, retry-history) imports contacts from AhaChat into the
  workspace's connected pages; AhaChat is asked about each page by itself, no
  token or connection is needed. `contactSyncs.startConnectImport`
  (`POST /v1/contact-syncs/connect-import`) also turns on a channel's history
  sync, so it additionally needs the `channels` scope (checked in its
  handler). Every
  one of them other than
  `messages.ts` calls `workspaceTokenAuthAPIForScope("contacts")` exactly
  once at import. `messages.ts` is the one exception: sending/reading
  messages, auto-replies, and flows for a contact are conversation/automation
  operations even though they hang off `/v1/contacts/{identifier}/...`, so it
  uses `inbox` (`sendMessage`, `listMessages`, `getMessage`) and `automation`
  (`triggerAutoReply`, `sendFlow`) instead.
  `apps/builder/__tests__/contacts-public-scope.test.ts` enforces this split
  — it fails compile/test if a new submodule (wherever it lives) forgets to
  declare a scope, or if `messages.ts`'s procedures drift onto `contacts`.

- **Automation** — covers flows, triggers, keywords (automated responses),
  AI agents, AI MCP servers, AI functions, AI files, ref links, Facebook Lead
  Ads automations, FB/IG/Threads/TikTok comment automations, IG story
  automations, magic links, QR codes, questionnaires (+ submissions), and
  spreadsheets — a full CRUD
  surface so an agent can build, publish, and inspect automations without
  human help via the builder UI. AI triggers were retired (dropped from the
  schema and this scope) in favor of the AI
  files/functions/MCP servers surface. Note this scope **is a contact-PII
  export path**: `GET /v1/questionnaires/{id}/submissions` returns the
  submitting contact's email and phone, matching the broadcasts-audience and
  minigames-players precedent (minting a token already requires workspace
  superAdmin). Six invariants:
  - *Keywords `type` filter* — `AutomatedResponse` serves two `FolderType`s
    off one table (`automatedResponse` for inbound/Contact,
    `outboundAutomatedResponse` for outbound/Page), disambiguated by the
    `type` column (invariant #17 in the root `AGENTS.md`). `type` must stay
    in the where-clause on every keywords path — never let it become fully
    optional in a way that drops the filter.
  - *`GET /v1/triggers` and `GET /v1/triggers/{id}` return real conditions
    and actions*, not the empty arrays the routes returned before this scope
    was widened. Any future trigger route must keep populating both via
    `triggerRepository.findWithConditions` rather than reintroducing a
    hardcoded `[]`.
  - *Comment automation `type` filter* — `CommentAutomation` serves
    fb-comments (`messenger`), ig-comments (`instagram`/`instagramFacebook`),
    threads-comments (`threads`) and tiktok-comments (`tiktok`) off one
    table. Every read and write must go through the channel's own service
    methods (`*Messenger`/`*Instagram`/`*Threads*`/`*Tiktok*`); a bare
    `workspaceId` + `id` where-clause lets `/v1/fb-comments/{id}` mutate an
    IG automation. The Threads/TikTok update and delete methods return
    nothing for a missing id, so their public handlers call
    `findThreadsOrFail`/`findTiktokOrFail` first to answer 404. The one
    cross-channel read is the `analytics.commentAutomation*` stats surface
    (scope `analytics`), which resolves the id with `findOrFail` and never
    writes.
  - *List endpoints default to all folders* — the builder's list pages scope
    to the root folder when no `folderId` is in the URL. Public list
    handlers pass `includeAllFolders: true`; omit it and `GET /v1/fb-comments`
    silently returns only unfiled automations.
  - *`type` is immutable on update* — the same shared-table discriminator that
    scopes reads also decides which worker consumer fires an automation, so a
    client-supplied `type` must never reach an update payload. The update
    request schemas still carry `type` (they derive from the create schema via
    `.partial()`), so every handler destructures it away (`const { type: _type,
    ...data } = input`) and `FbCommentAutomationWriteData` /
    `IgStoryAutomationWriteData` `Omit` it so a regression is a compile error.
  - *Every public router is scope-tested* — `apps/builder/__tests__/
    automation-public-scope.test.ts` drives the **real** routers through
    `call()` and asserts a non-`automation` token gets `FORBIDDEN` on every
    exported procedure. It iterates `Object.keys(router)`, so a newly added
    procedure is covered without a new test; a router wired to the wrong scope
    fails there.
  - *Bulk deletes and missed-comment runs* — `POST /v1/<channel>-comments/bulk-delete`
    passes that channel's `types` to `commentAutomationService.deleteMany`, so
    an id of another channel is ignored rather than deleted. The cross-channel
    `commentAutomations.*` router (`features/shared/comment-automation/api/public.ts`)
    starts a missed-comment run through the same `processMissedComments`
    function as the row action and reports its status; it never edits an
    automation.

- **Appointments** — covers appointment calendars, appointments, reminder
  dispatch audit reads, and external (Google/Outlook) calendar connections.
  Three invariants:
  - *`appUrl` must be resolved with `resolveTenantSettings`, never a
    `.query.ts` adapter.* `appointmentService.list` signs a per-row schedule
    token using `appUrl`, and the private `list-appointments.query.ts`
    adapter gets it via `assertCurrentUserCanAccessChatbot`, which resolves a
    better-auth session — a Bearer-token request has none. The public `list`
    handler in `features/appointments/api/public.ts` calls
    `resolveTenantSettings({ workspaceId })` directly instead, exactly like
    the invariant `public-list-queries-no-session.test.ts` pins for every
    other resource.
  - *External calendars must use `listWithConnectedCount`, never `list`.*
    `appointmentExternalCalendarService.list` returns raw `Integration` rows
    via a relational query; the sibling `IntegrationGoogleCalendar` table
    holds the OAuth token blob in its `auth` jsonb column.
    `listWithConnectedCount` selects explicit columns and never touches
    `auth` — it is the only safe shape to publish on this scope.
  - *Reminder dispatch listing must always pass `workspaceId` explicitly.*
    `AppointmentReminderDispatchListInput.workspaceId` is optional at the
    repository layer (it also backs the internal due-reminder scan across
    every workspace), so the public handler in
    `features/appointment-management/api/public.ts` must never omit it —
    omitting it would return dispatch rows across every workspace, not just
    the caller's.

- **Inbox** — covers conversations, conversation-scoped messages, inboxes
  (channels), saved replies (canned responses), workspace members (agents),
  and — enterprise only — teams, so an integration can build a full helpdesk
  client without a human session. Conversation and message mutations take a
  single resource id (`/v1/conversations/{id}/...`), not the private API's
  bulk-by-ids shape — and every one omits an actor (`assignedBy`/`userId`):
  a workspace token authenticates the workspace, not a user, and the
  underlying service methods already treat that field as optional. Also on
  this scope: `POST /v1/contacts/{identifier}/messages`, `GET .../messages`,
  and `GET .../messages/{messageId}` in `contacts/api/public/messages.ts` —
  see the Contacts note above for why those live under `inbox` despite their
  path. `POST /v1/messages/attachment-uploads` (`messages.createAttachmentUpload`)
  is on this scope too: the upload belongs to the token (a member's
  `resolveSenderForCaller` user, or no owner for a workspace, account or MCP
  OAuth token), and only that owner can send it. Three invariants:
  - *`conversationService.updateAssignment` scopes its `WHERE` by
    `workspaceId`, not just conversation id* — it was missing that clause
    until this scope's public routes were added, which would have made a
    bulk-by-ids assignment endpoint a cross-tenant write. Any future write on
    this service must scope by `workspaceId` the same way
    `updateArchived`/`updateBotEnabled` already do; don't reintroduce an
    `inArray(id, ids)`-only `WHERE`.
  - *`findConversation`/`findMessage` never resolve a better-auth session* —
    they used to call `assertCurrentUserCanAccessChatbot`, which throws for a
    Bearer-token request (no session exists).
    `apps/builder/__tests__/public-list-queries-no-session.test.ts` pins this
    for every public query function; add a new one there whenever a query
    function gains a public caller.
  - *Public message `create` sends without a `user`* — `messageService
    .createOutgoing`'s `user` param is optional specifically so a workspace
    token (which has no user) can send; don't reintroduce a
    `userService.findByIdOrFail(context.user.id)` call on this path the way
    the private API needs one for `tenantId`.

- **Broadcasts** — covers broadcasts, sequences, email topics, **and**
  WhatsApp message templates — four features share it because sequences,
  email topics, and message templates are broadcast-adjacent operations,
  not because they were designed together. The token picker only shows the
  bare label "Broadcasts" (`fields.tokenScopes.broadcasts`), so a
  superAdmin minting a `broadcasts` token should know it also grants full
  sequence CRUD (including deleting sequences and steps), full email topic
  CRUD, and WhatsApp template listing — there is no finer-grained scope to
  withhold just one of the four. Three things worth knowing:
  - *Cloud trial plans limit Messenger broadcast activation* — `create`,
    `updateDraft` with `saveAsDraft: false`, `schedule`, `resume`, and
    `resend` return `403 broadcastPlanLimit` when the rate exceeds 60/minute
    or a second Messenger broadcast would be `scheduled`/`sending` in the
    workspace. Its `data` contains `reason`, optional `planName`,
    `maxSendRatePerMinute`, `maxActiveBroadcasts`,
    `displayedSendRatePerMinute`, and `upgradeSpeedMultiplier`;
    `saveAsDraft: true` is never blocked. The `schedule` and `resume`
    operations accept optional nullable `sendRatePerMinute` (1-1000): omit it
    to keep the stored rate, or send `null` to clear it and use the applicable
    default when activation succeeds.
  - *Repeating broadcasts use the same scope and the same plan gates* —
    `create`/`updateDraft`/`schedule` with `schedulesType: "recurring"`
    activate a series. At activation only an explicit over-cap
    `sendRatePerMinute` returns `403 broadcastPlanLimit`; the
    active-broadcast cap is applied per run, so a run that finds no free slot
    is not an error but a `skipped/planLimit` row in
    `GET /v1/broadcasts/{idOrName}/occurrences`.
    The three read/preview operations (`preview-recurrence`, `run-groups`,
    `occurrences`) are part of the `broadcasts` scope; `occurrences` and
    `run-groups` return counts and run ids, never contact PII.
    `skip-occurrence` / `restore-occurrence` skip or restore runs of a
    repeating broadcast by local `dates` or `occurrenceAts` (also `broadcasts` scope, workspace-scoped
    lookup, rejected with 422 once the run started).
  - *`GET /v1/broadcasts/{idOrName}/audience` returns full contact PII*
    (email, phone, gender) to a workspace token, including a `read_only`
    one: minting any workspace token already requires workspace superAdmin,
    who has full contact PII in the UI regardless. A `read_only` `broadcasts`
    token is still, in effect, a bulk contact-PII export path for every
    broadcast's audience — call this out to anyone issuing such a token for a
    narrower purpose. A member principal (mobile JWT) is held to its own
    `emailAndPhone` permission: without it the audience's email and phone are
    masked, the audience preview drops email/phone filter conditions (as the
    builder's preview does), and the write paths (`create`/`updateDraft`/
    `resend`/`cloneBroadcast`) refuse a filter with such conditions
    (`BroadcastRestrictedFilterException`, 403 `broadcastRestrictedFilter`,
    via `usesRestrictedFields`).
  - *`upsertStep`'s request body has no `sequenceId` field* — the `{id}`
    path segment is the sole source of truth for which sequence a step
    belongs to. `publicUpsertSequenceStepRequest`
    (`features/sequences/schema/action.ts`) omits `sequenceId` from the
    shared base shape the private `upsertSequenceStepRequest` also uses. Do
    not add it back; a client-supplied `sequenceId` that disagreed with the
    path would have nothing enforcing which one wins.

- **Media** — this scope shipped in the enum/registry/i18n alongside `ads`
  but, like `ads`, carried no endpoints for a while. It now covers real
  workspace resources: the media library (folders/files CRUD, move,
  favourite) and dynamic (templated) images CRUD. As with every other
  scope, each public handler calls the same `packages/business` service
  method the private/action code calls; no business logic was duplicated
  to publish these. Three things worth knowing:
  - *Uploading a file is a three-step handshake, not a single call* —
    `mediaLibraryService.createFile` only accepts a `path` already living
    under the workspace's own storage prefix, and a workspace token has no
    session to hit the session-authenticated `/api/presigned-upload` route.
    `POST /v1/media-library/files/upload-url` mints a server-derived,
    workspace-scoped key (`presignUpload`) plus a 5-minute presigned `PUT`
    URL; the client `PUT`s the bytes to that URL, then calls
    `POST /v1/media-library/files` with the same `path` to register it.
    The key is never accepted from the caller — only the derived one is
    valid, closing the same cross-workspace vector `createFile`'s prefix
    check exists to guard.
  - *`GET /v1/media-library/files`'s `filter`/`folderId` precedence* —
    `filter: "favourite"` spans every folder and ignores `folderId`;
    `filter: "all"` and `filter: "recent"` both span every folder,
    differing only in sort order; omitting both `filter` and `folderId`
    lists root-level files only. See the comment on
    `mediaLibraryFileRepository.list`
    (`packages/database/src/repositories/media-library-file/repository.ts`)
    before changing this branch.
  - *`dynamicImages.*` never returns a raw storage key* — the DB column
    `DynamicImage.backgroundUrl` is a storage path, so every public route
    resolves it to a fetchable URL via
    `dynamicImageService.resolveBackgroundUrls` (batched once per request,
    not once per row) and also stamps an `imageUrl` trigger URL
    (`<brokerOrigin>/dynamic-images?dynamicImageId=<id>&userId={{user_id}}`)
    — the same template the builder's edit page shows the user. Never
    publish the bare `backgroundUrl` column value.

- **Channels** — covers channel configuration and operations: Messenger/Zalo
  tag sync, webchat management, Messenger personas, persistent menus, and
  SMTP. A token scoped to `["channels"]` is not authorized for workspace
  integrations.
  - *Webchat custom CSS is token-writable.* A `channels`-scoped token may set
    `customCss` without an additional in-handler permission check because
    minting a workspace token already requires workspace-super-admin access.
  - *Webchat welcome-flow ownership is always validated.* Public writes pass
    `welcomeFlowId` through `integrationWebchatService`, which verifies the
    flow belongs to the workspace before persisting it.
  - *Channel discovery.* `GET /v1/channel-integrations` (`?channel=` narrows)
    and `GET /v1/{whatsapp,messenger,instagram,zalo,tiktok}-channels[/{id}]`
    list connected channels with safe columns only (never credentials); they
    return the ids other routes need. `PATCH /v1/inboxes/{id}` currently sets
    `markReadOnOutbound` only and needs the `inbox` scope.

- **Integrations** — covers workspace integrations, AI provider credentials,
  external webhooks, event webhooks, and inbound webhooks
  (`/v1/inbound-webhooks…`, `/v1/inbound-webhook-channels`; see
  `docs/inbound-webhooks.md`). The endpoint URL an inbound webhook returns
  embeds a secret, so treat it like a credential (it is omitted for
  `read_only` tokens), and `getRequest` only returns
  the stored payload (which may hold personal data) with `includePayload=true`. A token scoped to `["integrations"]`
  is not authorized for channel configuration or operations.
  `GET`/`PATCH /v1/ai-platform` (also scope `integrations`) read and switch the
  workspace's AI Platform; prices and balances are in AI credits (1 credit =
  $0.001), the cost price and the markup are never returned, and `remaining`
  may be slightly negative.

- **Conversation routing and AI hand-over** — `POST
  /v1/conversations/{id}/thread-control` (`action` take/release/pass/sync; scope `inbox`)
  calls the same `channel-registry` functions as the inbox UI, including the check that the contact inbox belongs to the
  conversation's contact. `bypassThreadControlLock` is not exposed. A refused
  `take` returns `status: notEscalation` (200), not an error.
  `PATCH /v1/{whatsapp,messenger}-channels/{id}/handover-resume-flow` (scope
  `channels`) replaces the UI's super-admin gate. Meta Business AI hand-over
  lives under `/v1/inboxes/{inboxId}/ai-handover/*` with scope `integrations`:
  settings (GET also returns the apply-to-all status as `applyToAll`; PUT saves,
  saving off also stops a running enable), apply-to-all (POST switch, POST
  retry) and history. Apply-to-all messages and
  hands over real customers, so the POST is bounded: `dryRun: true` returns
  `eligibleCount` and changes nothing, and a real change must carry
  `confirmCount` (the most customers the caller accepts) or it is refused when
  more are eligible at that moment, or when a previous run is still winding
  down and the change cannot start immediately. This is a check at request
  time, not a cap on the run: customers who become eligible while it
  progresses are still included. Token calls record no requesting user.

- **Messenger templates and coexist** — `/v1/messenger/templates` (list, get,
  clone, edit, delete) and `/v1/messenger-channels/{id}/templates` (create, `/sync`)
  use scope `broadcasts`, like the WhatsApp templates. Delete removes only the
  local row (Meta has no delete in our integration; sync restores it).
  `PUT /v1/messenger/templates/{id}` edits a template's components on Meta
  (`POST /<Meta template id>` with `components` only, like v1): the body is
  the create body without `name`, `language` and `category`, which cannot
  change, and it must carry every component to keep because Meta replaces them
  all. Only `APPROVED`, `REJECTED` and `PAUSED` templates can be edited (a
  `PENDING` one is a 422 before any Meta call). The template goes back to
  review (`status` is normally `PENDING` in the response), the local row is
  re-synced at once (if that sync fails or Meta's list omits the template, the
  row is marked `PENDING` and the response is still a success; the next sync
  reconciles it), and the values of content sets for fields the
  template no longer has are dropped from this Page's row only (other Pages'
  copies keep theirs and leave the group, because the parameter signature
  changes). A template with a footer, a video or document header, named
  parameters or quick-reply buttons is a 422 (the body cannot carry them, so
  Meta would drop them). Sending the stored header image link keeps the image:
  the template is first refreshed from Meta (the stored link expires), and a
  failed refresh is a 422 asking for the image again. Clone
  targets only Pages of the token's workspace and copies the source's content sets
  sets (all or nothing) onto clones in the same workspace. A template can keep up to 20 named
  content sets (e.g. `Tết`, `Trung thu`): `get` and `list` return them as
  `contentSets` (`name`, `isDefault`, `params` keyed like `parameters`; null
  when none). A set name is unique on a template without regard to case, at
  most one set is the default and the first set saved becomes it. Sets are
  matched across Pages by name. `PUT .../{id}/content-sets` adds or replaces a set
  (`{ name, params, isDefault?, renameFrom?, targets? }`, where `targets` is
  `[{ templateId, params? }]`: a target without `params` gets the shared ones,
  one with its own `params` gets those (a Page with custom content), and each
  needs at least one value; a
  target without the `renameFrom` set is a 422, set names are Unicode-normalized, an unknown
  key is a 422 listing the valid ones, blank values are dropped, at least one
  value is needed) and `DELETE .../{id}/content-sets` (`name`,
  `targets?`, `[{ templateId }]`) deletes one; the default set cannot be deleted while the template has other sets (422 listing the Pages), the last remaining set can. Without
  `targets` only that template changes; with them they are exactly
  the templates written, in one transaction, and every id must be a template of
  the workspace with the same name, language and fields (an exact match of its
  `parameters`) or nothing is saved (422 listing the ids). Both return
  `{ updated, unchanged }`. `GET .../{id}/content-sets` lists every Page's copy
  (same name and language) with its Page name, review status, `contentSets`
  and `compatible` (false when the fields differ), plus each set name's coverage, so an agent picks the
  `targets` without one `get` per Page. `GET /v1/messenger-channels/{id}/content-sets` lists a channel's templates
  with `pageCount`, `filledCount`, `coverage` (`none`, `partial`, `full`), the
  set names and whether a set's values differ between Pages, filtered by
  `filter` and `search` and paged with `page` and `perPage`; `counts` is the
  number of templates per filter over the whole channel (grouped in SQL by
  `MessengerMessageTemplate.parameterSignature`). Release step: run the
  migration, then
  `pnpm --filter @chatbotx.io/database backfill:messenger-template-signature`.
  Until the backfill, a template whose signature is still NULL counts only as
  itself (it is never grouped with another copy).
  A `sync` that changes a
  template's fields drops the values of the fields it no longer has from every
  set, and the sets left empty. A Messenger template broadcast (`broadcasts.create` and
  `updateDraft`) takes an optional root `contentSets`: an ordered list of 1 to
  20 rows `{ templateName, language, setName }` (trimmed, NFC; the set name is
  matched without regard to case). Discover the names, languages and sets with
  `messengerTemplates.list` (`name`, `language`, `contentSets`) or
  `messengerTemplates.get`. The server expands the rows into targets, then runs
  the usual broadcast rules on the result (the same rules as a hand-built
  payload). Page eligibility is the one the builder's Page picker uses: a
  connected Messenger Page of the workspace; the template must be approved.
  Precedence:
  - **No `targets`:** the broadcast is sent from every eligible Page that has a
    template with a row's name and language holding that row's set. A Page two
    rows cover uses the LAST of them (its template and its set). Values are the
    set's, with the template's default set filling what the set leaves out. A
    row that covers no Page is a 422 on `contentSets.N`.
  - **With `targets`:** the Pages are exactly the targets (`targets: []` is a
    422). A target's own `templateId` wins; a row only supplies a missing
    `templateId` (a target with none and no covering row is a 422 on
    `targets.N.templateId`), and fills only a target whose template is the
    row's template on that Page. A target whose explicit template differs gets
    no row values (its own `templateParams` / `templateData`, else its
    template's default set). `templateParams` win over the row's values;
    `templateData` wins entirely.
  - **Rejected with `contentSets` (422 naming the field):** a top-level
    `templateId`, `templateData`, `templateParams` or `flowId`, a flow target,
    and a channel without content sets.

  Example: `{"channel":"messenger","subaction":"messengerTemplateMessage",
  "schedulesType":"now","schedulesAt":null,"contactFilter":{"operator":"and",
  "conditions":[]},"contentSets":[{"templateName":"promo","language":"vi",
  "setName":"Tết"}]}`. Header image URLs (create and
  clone) must resolve to a public address, and an unauthenticated image
  download does not follow redirects. `PUT /v1/{whatsapp,messenger,instagram}-channels/{id}/coexist`
  (scope `channels`) toggles coexist history sync.

- **Channel settings and bot simulator** (scope `channels`) —
  `GET/PUT /v1/{messenger,instagram}-channels/{id}/settings` read and replace
  the welcome flow, persistent menu, ice breakers (and Messenger personas)
  through the same writers as the builder form
  (`features/integration-{messenger,instagram}/lib/update-*-settings.ts`); both
  call `flowService.assertAllExist` first, so a flow of another workspace is
  refused before anything is saved or pushed to Meta. `GET/PATCH
  /v1/tiktok-channels/{id}/comment-to-message` read (live from TikTok) and set
  Comment-to-Message via `tiktokIntegrationService`; TikTok's eligibility
  rejection text is returned as-is. `GET /v1/bot-simulator/link` returns the
  `/bs/...` preview link after the same checks the preview page runs.

- **Broadcasts** — `broadcasts.list` filters by `status`, `name`, `channel`
  and a `scheduledFrom`/`scheduledTo` window and accepts `sort`; each broadcast
  now carries its channel, subaction, template, contact filter and per-page
  targets. `POST /v1/broadcasts/{id}/stop` stays available on a trial-expired
  or over-limit workspace (the builder allows it too) but not to `read_only`
  tokens. A broadcast's status changes (`move-to-draft`, `stop`, `resume`)
  are refused with 400 `broadcastStateChangeCooldown` when the previous one
  was less than 5 seconds ago; try again shortly (the builder gets the same
  message). `emailTopics.list` accepts `sort`.

- **Contacts and analytics extras** — `contacts.setCustomField` and
  `contacts.applyCustomFieldOperations` accept `clientTimezone` to anchor a
  date-only value (default: the contact's, then the workspace's zone).
  `contactScans.list` accepts `integrationId` and `sort`. Analytics adds
  `GET /v1/analytics/flows/{flowId}/smart-delay-stats` (wait/follow-up
  `{waiting, sent}` per node of the draft version; kept apart from `flowStats`
  so its shape does not change) and four comment-automation routes under
  `/v1/analytics/comment-automation/*` (replies per day, customer comments, bot
  replies, errors). The customer comment texts are PII and are returned
  verbatim to any `analytics`-scoped token, as the dashboard shows them; the
  errors route also returns each contact's name and avatar.
  `magicLinkContacts`/`refLinkContacts` deliberately omit name and avatar.

- **Workspace settings (scope `settings`)** — the 13th scope, added for
  `GET/PATCH /v1/workspace/settings`: the Default Reply flow (id) and its frequency, the bot
  reply delay (3–180 s or null), Conversions API Limited Data Use, the logo
  URL and the Settings → Advanced values (target country, language, timezone,
  clock time format `24-hour`/`12-hour`, brand color, development mode). They
  change what the workspace sends to customers and reports to Meta, so they sit
  outside the resource-area scopes. The service writes a strict
  allow-list of those eleven columns (`workspaceService.updateSettings`), so a
  token can never touch the name, plan, status, owner or tenant. Only
  `scopes: null` tokens gain the scope automatically; pick it explicitly for
  restricted tokens. No migration: scopes are stored as plain text. `logo` is read back as an absolute URL (uploaded logos are stored as storage paths) and written as an http(s) URL; an external URL is loaded by every member's browser, so set only images you trust. An empty PATCH returns the settings unchanged.

- **Meta AI agent** — scope `integrations`: `/v1/inboxes/{inboxId}/meta-business-agent/*`
  (status and checklist, business info, FAQs, instructions, store connection,
  test chat, turn on/off; 18 procedures, MCP confirmation on every write). A
  `read_only` token reaches only the GETs; `DELETE` (turn off, disconnect the
  store) works for a full token even when the trial has expired. Contract and
  error codes: `docs/meta-business-agent.md`.

- **WhatsApp calls, CAPI and templates** — scope `integrations`:
  `GET /v1/whatsapp/calls` (cursor-paginated history of every call of the
  workspace; the recording's storage path is never returned, only
  `hasRecording`), `.../{id}/recording` (15-minute signed URL),
  `.../{id}/transcript`, `.../{id}/summary`, `POST .../{id}/summary/generate`
  (writes an AI summary; `provider` may be omitted when exactly one is
  connected, otherwise list them with `GET /v1/whatsapp/calls/summary-providers`). These are customer PII and calling
  is paid, so only `scopes: null` and explicit `integrations` tokens reach
  them. Scope `channels`: `PUT /v1/{whatsapp,messenger,instagram}-channels/{id}/capi/dataset`,
  `.../capi/test-event-code` and `POST .../capi/test-event` (the test names its customer with
  `contact` or `messagingId`; none is picked for you) (the dataset is
  validated with Meta; while a test event code is set every CAPI event goes to
  Test Events). The channel list shows `capiConnected` (events are sent right
  now), `capiTestEventCode` and `capiDisconnected`; `hasCapiScope` is a legacy
  cached flag. `PUT .../{id}/capi/dataset` without `datasetId` creates a
  dataset with the channel's stored token (either way it clears a disconnect,
  but sending resumes only when `capiConnected` reads true afterwards) and
  `DELETE .../{id}/capi` disconnects and removes a dedicated token. The
  dedicated Conversions API token is minted by the Connect button under
  Conversions → Destinations (a browser OAuth step with no token-based
  equivalent). Pasting a dataset ID and access token has an API equivalent,
  `PUT .../{id}/capi/custom-connection` (`{channel}Channels.connectCustomCapi`),
  which replaces the destination's Meta credential: it needs a `full` token with
  scope `ads` (not `channels`), is limited to 5 attempts a minute per workspace
  (`rateLimited`), is audited with the token id and never returns, logs or stores
  the access token in clear, and a Meta refusal is `invalidToken`. A test event
  takes an optional per-request `testEventCode` (never stored) and an optional
  `contact`; without a code the call still uses the saved Page-wide code
  (deprecated). Scope `broadcasts`: `GET /v1/whatsapp/templates/{id}`,
  `POST /v1/whatsapp-channels/{id}/templates/sync`,
  `GET /v1/whatsapp/templates/catalog-products`, and WhatsApp Flows
  (`GET /v1/whatsapp/flows`, `.../{flowId}/screens`,
  `POST /v1/whatsapp-channels/{id}/sync-flows`). Scope `integrations`:
  calling settings (`GET/PATCH /v1/whatsapp-channels/{id}/calling`, `PUT
  .../calling/hours`; the Meta-side fields are applied first and the local
  switches mirrored only after Meta accepted, as in the builder; calling is
  paid and recording stores customer audio, hence the scope). Scope `inbox`:
  `POST /v1/conversations/{conversationId}/whatsapp-template` (queues an
  approved template past the 24-hour window; delivery is asynchronous and the
  worker refuses a template that is not approved or belongs to another number)
  and `.../whatsapp-call-permission` (Meta's call-permission request, limited
  by Meta to 1 per 24 h and 2 per 7 days per customer, checked first).

- **Sequences** — `sequences.list` filters by `name`, `folderId` and `active`
  and accepts `sort`; `sequences.update` accepts `folderId` (null = no
  folder). A `folderId` on create or update must be a `sequence` folder of the
  workspace, and a folder's parent must belong to the same workspace and folder
  type (`folderService.create` no longer resolves a parent by id alone).
  Managing sequence folders themselves is not exposed on the public API yet.

- **Meta Catalog and ad images** — scope `ecommerce`:
  `GET /v1/products/meta-catalog` (connection without its credential, plus the
  sync history), `GET .../meta-catalog/businesses`, `POST /v1/products/meta-catalog`
  (create an empty catalog and bind it), `POST .../select` (bind and import,
  202) and `POST .../sync` (push products, 202); a second run while one is
  active returns 409. `DELETE /v1/products/meta-catalog` disconnects (409
  while a sync or import runs, allowed on a trial-expired workspace);
  connecting stays private (Meta OAuth).
- **Channel disconnect** — scope `channels`: `DELETE /v1/messenger-channels/{id}`
  and `DELETE /v1/instagram-channels/{id}` run the builder's disconnect (Meta
  unsubscribe, running history sync ended, CAPI events removed; contacts and
  conversations kept). Like every DELETE they stay open on a trial-expired
  workspace. Connecting stays private (Meta OAuth).
  Scope `ads`: `POST /v1/ads/campaigns/upload-image` returns `imageKey`,
  `fileId` and a presigned PUT URL inside the workspace's ads-creative prefix
  (same type/size checks as the builder; the create-time preflight still proves
  ownership), and `ads.checkCampaignPrerequisites` now reports
  `reconnectNeeded`. The 25 MB base64 cap on `upload-video` is unchanged on
  purpose. A connection without a channel FK is listed with
  `integrationId: ""` and cannot be disconnected through the API.
  Scope `ads`: `GET /v1/ads/partnership-content` lists the creator posts an
  Instagram channel can promote and `POST /v1/ads/partnership-ads` creates a
  PAUSED partnership ad from one; both answer 409 `adsReconnectRequired`
  (`data.network`) when Meta says a permission is missing, which only the
  builder's Instagram reconnect can grant.

- **Imports** — a token can run a whole import without the browser's session
  upload: `POST /v1/contacts/imports/upload-url` (scope `contacts`) and
  `POST /v1/products/imports/upload-url` (scope `ecommerce`) validate the file
  (MIME, extension, format, declared size) against the import registry, record
  a pending `import` file for the workspace and return a presigned PUT URL.
  `GET /v1/{contacts,products}/imports/files/{fileId}/headers` reads the header
  row (only for a file of that import type — another type reads as "not
  found"), and `GET /v1/{contacts,products}/import-template` returns the
  CSV text / base64 XLSX template. `contacts.import` and `products.startImport`
  (`POST /v1/products/imports`, with `columnMap`) return 409 while another import
  of that type is pending or processing; `GET /v1/products/imports` and
  `.../{id}` read product import jobs like the contact ones.

- **Minigames** — this scope shipped in the enum/registry/i18n alongside
  `ads` but, like `ads`, carried no endpoints for a while. It now publishes
  minigame CRUD, enable/disable, per-contact play-history reads, and a
  players (participants) list — its first endpoints. As with every other
  scope, each public handler calls the same `packages/business` service
  method the private/action code calls; no business logic was duplicated to
  publish these.
  - *`GET /v1/minigames/{id}/players` returns contact display PII*
    (`fullName`, `firstName`, `lastName`, `avatar` — no email/phone) with no
    field-level gating, same rationale as the broadcasts-audience note
    above.
  - *`GET /v1/minigames/{id}/plays` is not paged* and is hard-capped at 200
    records by `MAX_PLAY_RECORDS`
    (`packages/business/src/minigame/minigame-contact-service.ts`).
  - *`PUT /v1/minigames/{id}` is a full replace* and passes
    `originalPrizeQuantities: null`, so a token write honors submitted prize
    quantities verbatim — a GET → modify → PUT round-trip discards any prize
    stock decremented by plays that happened in between. `PATCH
    /v1/minigames/{id}` is the safe partial update: only the top-level
    settings objects present in the request body are merged over the current
    row, so omitting `prizeSettings` preserves live stock. Never expose
    `originalPrizeQuantities` on the public request schema.
  - *`POST /v1/minigames/bulk-delete`* deletes multiple minigames by id in
    one call, mirroring `minigameService.deleteMany` (also used by the
    private bulk-delete action).
  - *A duplicate name is a `nameAlreadyExists`/409* from `minigameService`,
    declared on all three write routes (`POST`, `PUT`, `PATCH`) — not the 500
    the raw Postgres unique violation used to produce.

### Mini Apps scope

`mini-apps` covers `/v1/mini-apps/*` (`apps/builder/src/features/mini-apps/api/public.ts`): list, get, validate, create, update, delete, publish to WhatsApp and list answers. Mini Apps are exchanged as WhatsApp Flow JSON; the stored editor definition never leaves the builder. `POST /v1/mini-apps/validate` writes nothing but is a POST, so a `read_only` token cannot call it. Publishing calls Meta's Flows API on the chosen WhatsApp number and mirrors the Flow into `WhatsappFlow`; it is gated by `mini-apps` only, not `integrations`. Scope wiring is pinned in `apps/builder/__tests__/mini-apps-public-api.test.ts`.

### Ads scope — endpoint-to-scope table

`ads` shipped in the enum/registry/i18n from day one (alongside `channels`,
`integrations`, `minigames`, `appointments`, `media`) but carried no endpoints
until this table's routes were added — a token scoped to `["ads"]` reached
nothing before. It now covers Ads conversion-rule CRUD, the CTWA/CTM/CTID funnel and
CAPI-delivery reads, the conversion export, ad-account reads, and the full
messaging-ad campaign lifecycle (create/retry/publish/pause/delete + video
upload). Every handler below calls the same `packages/business` service
method the corresponding UI action/oRPC procedure calls
(`.agents/rules/data-access.md`).

The scope also covers the **Google Ads** operations: three reads
(`googleAds.getStats`, `googleAds.listEvents`, `googleAds.getConnection`) plus
the Inbox order setting (`googleAds.getOrderSettings`,
`googleAds.updateOrderSettings`, a PATCH that a `read_only` token cannot call;
`apps/builder/src/features/integration-google-ads/api/public.ts`), and the
**TikTok Events** operations (`tiktokEvents.*`: connection get/connect/update/
disconnect, `sendTestEvent`, `listEvents`; see
`docs/ads-conversion-tracking.md`), and the store's **order ad signals**
(`ecommerceSettings.getAdSignals` / `updateAdSignals`, on the
`ecommerceSettings` router but scope `ads`: they decide what reaches the ad
platforms). They are
GETs, so `read_only` tokens work, and they are hidden MCP tools (reachable
through `search_tools`/`call_tool`). Other writes (recording a conversion, retry,
connect, consent) stay UI-only. Two call-outs, following the questionnaires and
minigames precedents:

- *`GET /v1/google-ads/events` returns `identity.id` and Google's error text.*
  `identity.id` is the order or event ID the flow chose to send and can contain
  contact data; `error` is Google's sanitized failure text. Click IDs are
  masked and the row's click, transaction and request IDs are redacted from
  `error`; no workspace, contact-inbox or claim data is returned. Minting a
  token already requires a workspace super admin, who sees the same data in the
  settings history.
- *`GET /v1/google-ads/connection` never returns credentials*, only status, the
  conversion consent view and the synced conversion actions.

The scope also covers **manual Meta Conversions API signals**
(`metaCapiEvents.create` — `POST /v1/contacts/{identifier}/meta-capi-events` — and
`metaCapiEvents.get` — `GET /v1/meta-capi-events/{id}`;
`apps/builder/src/features/meta-conversions/api/public.ts`). They are hidden MCP
tools. `create` is a POST, so a `read_only` token cannot send, and it delivers synchronously
(returns the final status); `get` is a GET and re-reads the stored outcome. Neither exposes the hashed customer data, the raw Meta error or the author; see
`docs/ads-conversion-tracking.md` ("Manual signals"). Scope wiring is pinned in
`apps/builder/__tests__/meta-capi-events-public-scope.test.ts`.

The scope also covers the **Conversions** section (`docs/conversions.md`;
`apps/builder/src/features/conversions/api/{public,public-imports}.ts`). Reads are
GETs, so a `read_only` token works: `conversions.getOverview`
(`/v1/conversions/overview`), `conversionSettings.get` (`/v1/conversions/settings`),
`conversionDestinations.list` / `.get` (`/v1/conversion-destinations[/{destinationKey}]`),
`conversionEvents.list` / `.get` (`/v1/conversion-events[/{id}]`),
`conversionEvents.getImportTemplate`, `.peekImportHeaders`, `.listImports` and `.getImport`
(`/v1/conversion-events/import-template`, `.../imports/files/{fileId}/headers`,
`.../imports[/{id}]`), `ads.listRuleStats` and `ads.suggestRules`. Writes need a `full` token:
`conversionSettings.update` (PATCH), `conversionEvents.send` (`POST /v1/conversion-events`, up
to 100 events), `.retry` and `.resend` (`/v1/conversion-events/{id}/retry|resend`),
`.createImportUpload`, `.startImport`, `.testImportRow` (`.../imports/upload-url`, `.../imports`,
`.../imports/test-row`), `.cancelImport` (`.../imports/{id}/cancel`, allowed on an expired
trial), `ads.batchCreateRules` and `ads.testRule` (`/v1/ads/conversion-rules/batch`,
`/{id}/test`). `conversionEvents.send`, `.retry`, `.resend`, `.startImport`, `.testImportRow`,
`metaCapiEvents.create` and `ads.testRule` send to Meta and are `confirm_outbound` for MCP.
`conversionEvents.send`, `.testImportRow` and the dry runs and test sends of
`metaCapiEvents.create` share a limit of 5 calls per 10 seconds per workspace (429 with
`Retry-After`). A dry run and a test send reserve nothing: an `Idempotency-Key` header on them is
refused (`dryRunNotIdempotent`, `testNotIdempotent`). Event items carry the customer's contact id
and name but never email or phone; the `search` filter of `conversionEvents.list` may match them
because a token reads the whole workspace. Tokens and MCP OAuth are workspace-level: they
carry no member, so the member contact scope and permission keys do not apply to them (a
workspace-token surface reads the whole workspace). A mobile member session reaches none of
these routes (not in `MOBILE_MEMBER_ROUTES`, and no member scope grants `ads`: 403). Ranges older than 13 months are 400 `rangeTooOld`.
Scope wiring and the caller scope are pinned in `apps/builder/__tests__/conversions-public-api.test.ts` and
`apps/builder/__tests__/conversions-caller-scope.test.ts`.

Two invariants specific to this scope:

- **The campaign-lifecycle mutations deliberately omit
  `assertWorkspaceSuperAdmin`** — present on the private `adsCampaignAPI`
  (`features/ads-campaign/api/private.ts`), it resolves the session user via
  `getCurrentUserAndTargetWorkspace`. A workspace-token request never has a
  session user (the token stack never runs `authMiddleware`), so the private
  guard would throw `errors.superAdminRequired` on every token call. Per the
  auth-flow section above, a workspace token authenticates the workspace,
  not a member, and minting a token already required the caller to be a
  workspace superAdmin — so the guard is correctly absent, not an oversight.
  Any future ads-campaign endpoint copied from the private router must drop
  this guard on the public path, the same way `features/coupons/api/public.ts`
  and the contacts public surface never re-check member-level permissions.
- **`createdBy` is `null`/omitted on every token-created campaign** — a token
  has no associated user, mirroring the `createdById: null` precedent in
  `features/coupons/api/public.ts`. Never resolve it from a session that
  does not exist on this path.

## Adding a new scope value

1. Add the value to `workspaceApiTokenScopes` in
   `packages/database/src/partials/workspace-api-token.ts` (no migration —
   the column is `text[]`).
2. Register it in `workspaceApiTokenScopeRegistry`
   (`apps/builder/src/features/workspaces/lib/workspace-token-scopes.ts`) —
   the `Record<WorkspaceApiTokenScope, …>` type fails compile until you do,
   the same invariant as `Record<ChannelType, …>`.
3. Add the `fields.tokenScopes.<scope>` label to
   `apps/builder/messages/en.json` and every other locale (CI enforces full
   key parity).
4. Use `workspaceTokenAuthAPIForScope("<scope>")` on the new endpoints.

Existing scoped tokens do not gain the new scope; only `null`-scoped tokens
can reach it.

The `places` scope covers the Places Near Me endpoints (place categories and
locations). Tokens with an explicit scope list must be edited to add it;
tokens with `scopes: null` get it automatically.

## Token management

- Creating and revoking tokens requires the caller to be a workspace
  `superAdmin` (`requireWorkspaceTokenSuperAdmin`) — a plain member must not
  be able to bypass their granular role by minting a `full` token.
- Create/delete emit audit records (never the raw token or hash), best-effort
  so an audit failure cannot fail a committed write.
- Delete invalidates the token cache tag; a Redis failure there is logged and
  bounded by the 300s TTL.

## Channel API tokens (integration-api)

API-channel credentials (`cbx_api_<random>` tokens and signing secrets) share
the same credentials module: `generateApiChannelToken` /
`generateSigningSecret` / `hashToken` from
`@chatbotx.io/business/workspace-api-token/credentials`. They are verified
hash-only by `channelApiTokenAuthMidddleware` via
`findIntegrationApiByTokenHash`. Do not add a builder-local re-export of
these helpers — import from the business package directly.

## API-first parity guard

`apps/builder/__tests__/api-parity-manifest.test.ts` classifies every UI server
action (`features/<feature>/actions/*.ts`) in `api-parity-manifest.json` as
`covered:<feature>` (the feature has a public workspace-token router) or
`private:<reason>` (UI-only on purpose). A new action missing from the manifest
fails CI, so a UI capability cannot ship without an API decision. `covered:` is
feature-level; add the public route in the same PR when you add the action.
Entries marked `private:no public surface yet` are not yet audited, not
approved as UI-only.

## Contact reads and exports (W6 notes)

- `contacts.list`/`contacts.get` return `avatar` as a resolved URL (same as the
  builder), never the stored key.
- `contacts.export` `fields` need a kind prefix: `sys:<column>` (firstName,
  lastName, fullName, email, phoneNumber, gender, source, lastReadAt,
  blockedAt, contactId, sourceUserId = WhatsApp BSUID, adIds = every ad id the
  contact came from, oldest first, at most `CONTACT_AD_IDS_LIMIT` = 50), `cus:<customFieldId>`,
  `tag:<tagId>`. A key without a prefix is rejected (422).
- `POST /v1/contacts/filter-value-labels` is a pure read (id lists too large
  for a query string) that names the tag ids a `contactFilter` references; it is
  allow-listed for `read_only` tokens and trial-expired workspaces. Only tags:
  sequence, broadcast, ref-link, inbox, member and team names belong to other
  scopes and come from their own list routes.
- Simpler inputs (all additive, the previous shapes still work):
  `POST /v1/conversations/{conversationId}/whatsapp-template` takes the same
  flat `templateParams` as broadcasts; the import header routes return
  `suggestedColumnMap` (the builder's header matching), and
  `POST /v1/products/imports` recognises columns and the file format itself
  when `columnMap`/`format` are omitted; `PATCH` on
  `/v1/messenger-channels/{id}/settings`, `/v1/instagram-channels/{id}/settings`
  and `/v1/inboxes/{inboxId}/ai-handover/settings` changes only the sent
  fields, and Messenger personas take `{name, profilePictureUrl}`;
  `GET /v1/whatsapp-channels/{id}/calling` returns `callHoursInput`, ready to
  edit and send to `PUT .../calling/hours`; `POST /v1/products/meta-catalog/sync`
  defaults `catalogId` to the bound catalog.
- Template broadcasts take flat `templateParams` (`{"body.1": "Ann",
  "header": "https://.../a.jpg"}`, also per `targets[]` entry) instead of
  Meta's nested `templateData`; the keys are the `parameters` that
  `GET /v1/whatsapp/templates/{id}` and `GET /v1/messenger/templates/{id}`
  now return. The server builds `templateData` with the builder's own template
  helpers; a missing, unknown or invalid key is a 422 naming the keys, and a
  multi-product (MPM) button still needs `templateData`. `templateData` keeps
  working, but not together with `templateParams`.
- `POST /v1/broadcasts/audience/preview` counts (`total`) and lists the
  contact inboxes a broadcast *would* reach (same selectors as
  `broadcasts.create`, the audience window applied) before anything exists. It
  is a pure read that stays open on trial-expired workspaces, but a
  `read_only` token cannot call it: it pages every contact of the workspace
  and takes an arbitrary `contactFilter`.
- `POST /v1/contacts/bulk/sequences/remove` is the bulk counterpart of
  `bulk/sequences`. `POST /v1/contacts/bulk/tags/by-stats` queues the same
  background job as the builder's "tag everyone behind this stat" (sources
  `broadcast`, `sequenceStep`, `commentAutomation`); it is attributed to the
  workspace owner because a token has no member. The comment-automation
  drill-down is `GET /v1/analytics/comment-automation/contacts`.
- `adsEligible` is false for Instagram accounts connected through native
  Instagram login; only Facebook-login accounts can run click-to-message ads.
- `GET /v1/bot-fields` takes `name`, `folderId` (`"0"` = no folder) and `sort`.
- BSUID and WhatsApp username are on the contact-inbox resource
  (`sourceUserId`, `sourceUsername`); a BSUID-only contact is keyed by it in
  `sourceId`.

## Useful tests

- `apps/builder/__tests__/workspace-token-auth-middleware.test.ts`
- `apps/builder/__tests__/workspace-token-scope-enforcement.test.ts`
- `apps/builder/__tests__/workspace-token-scope-registry.test.ts`
- `apps/builder/__tests__/broadcasts-public-scope.test.ts`,
  `sequences-public-scope.test.ts`
- `apps/builder/__tests__/appointments-public-scope.test.ts`
- `apps/builder/__tests__/appointment-calendars-public-api.test.ts`,
  `appointments-public-api.test.ts`, `appointment-reminders-public-api.test.ts`,
  `appointment-external-calendars-public-api.test.ts` — handler-behavior tests
  for the appointments scope's four routers
- `apps/builder/__tests__/contacts-public-scope.test.ts`
- `apps/builder/__tests__/contacts-crud-public-api.test.ts`,
  `contacts-tags-and-fields-public-api.test.ts`,
  `contacts-notes-public-api.test.ts`, `contacts-sequences-public-api.test.ts`,
  `contacts-inboxes-public-api.test.ts`, `contacts-filter-fields-public-api.test.ts`,
  `contacts-export-public-api.test.ts`, `contacts-export-files-public-api.test.ts`,
  `contacts-bulk-public-api.test.ts`, `contacts-refresh-profile-public-api.test.ts`,
  `contacts-import-public-api.test.ts`, `contact-scan-public-api.test.ts`,
  `folders-public-api.test.ts` — handler-behavior tests, one per public-API
  submodule (some under `features/contacts/api/public/`, some in the owning
  sibling feature's own `api/public.ts`)
- `apps/builder/__tests__/ads-public-scope.test.ts` — real-router scope
  wiring for both `features/ads/api/public.ts` and
  `features/ads-campaign/api/public.ts` (merged into one `ads` router)
- `apps/builder/__tests__/ads-reporting-public-api.test.ts` — the five Ads reporting
  procedures (`features/ads/api/public-reporting.ts`, `docs/ads.md`), including the `adsAdmin` scope
- `apps/builder/__tests__/ads-public-api.test.ts`,
  `ads-campaign-public-api.test.ts` — handler-behavior tests; the latter
  asserts a campaign mutation succeeds with no session user in context (the
  `assertWorkspaceSuperAdmin` regression guard) and that `createdBy` is never
  set from one
- `apps/builder/__tests__/google-ads-public-api.test.ts` — real-router `ads`
  scope wiring and the field redaction for the three read-only `googleAds.*`
  operations in `features/integration-google-ads/api/public.ts`
- `apps/builder/__tests__/create-workspace-token-action.test.ts`
- `apps/builder/__tests__/delete-workspace-token-action.test.ts`
- `apps/builder/__tests__/integration-api-token-hash.test.ts`
- `packages/business/__tests__/workspace-api-token.service.test.ts`
- `packages/business/__tests__/ads-conversion-rule.service.test.ts`
  (`findOrFail`)
- `packages/variables/__tests__/system-fields.test.ts` (`{{api_key}}`)

### AI credit reports

AI credit reports are personal only. No workspace report endpoints are exposed.
Personal operations under
`/v1/account-ai-credit-usage` require an account token with the explicit
`ai_credit_usage` grant; `workspace_data` does not imply it, and workspace
credentials cannot use it. See [AI credit usage](../ai-credit-usage.md).

### White-label legal pages

`/v1/white-label/legal-pages` (get, update, preview) is account-token only and
needs the explicit `legal_pages` grant. It is not in the default account-token
scopes, `workspace_data` does not imply it, and workspace credentials cannot use
it. The tenant is always the token owner's, never an input. A `read_only` token
can read and preview but not update. See
[White-label legal pages](../white-label-legal-pages.md).
