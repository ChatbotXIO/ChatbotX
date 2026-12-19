# AGENTS.md — Context for AI assistants

This file summarizes how **ChatbotX** (this repository) is structured and how to work in it safely and consistently. Prefer it as a map; read adjacent code and `.agents/skills/*` for deep dives.

## What this project is

- **Product:** Open-source omnichannel chatbot platform (inbox, flow builder, AI agents, broadcasts, webhooks, public APIs, CLI, MCP).
- **Agent-first:** the primary user is an **AI agent** driving the product through the public API, the CLI, and the MCP server. The web UI is a secondary client of the same capabilities. A feature that exists only in the UI is invisible to agents — see invariant 23.
- **Architecture:** **pnpm** workspaces + **Turborepo**. Shared packages use the **`@chatbotx.io/*`** npm scope.
- **License:** Community Edition is **MIT**; enterprise-specific code may fall under a separate commercial license (see `apps/builder/src/enterprise/LICENSE`).

## Requirements

- **Node.js** >= 24
- **pnpm** 10.x (see root `package.json` `packageManager`)

## Repository layout

| Path              | Role                                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `apps/builder`    | **Next.js** web app (product UI). Default dev URL often `http://localhost:3123` (see `.env.example`).                   |
| `apps/worker`     | **BullMQ** (and related) background jobs: chat, AI, triggers, webhooks, analytics, sequences.                           |
| `apps/realtime`   | uWebSockets.js gateway consuming Redis Streams for workspace and guest event delivery.                                  |
| `apps/cli`        | Command-line client (`chatbotx`).                                                                                       |
| `apps/mcp-server` | MCP server exposing public API surfaces.                                                                                |
| `apps/javascript-executor` | Internal HTTP service that executes flow-step JavaScript in isolated-vm.                                      |
| `packages/*`      | Shared libraries: `database` (Drizzle + PostgreSQL), `ui`, `sdk`, `worker-config`, `ai`, etc.            |
| `integrations/*`  | Channel and vendor integrations (WhatsApp, Messenger, Instagram, Threads, Telegram, Zalo, TikTok, webchat, SMTP, OpenAI, Google Sheets, …). |

## Stack (high level)

- **TypeScript 5**, **React 19**, **Next.js 16** (builder)
- **Drizzle ORM** + **PostgreSQL** (with **pgvector**)
- **Redis** + **BullMQ** for queues
- **S3-compatible** storage (e.g. RustFS locally via Docker)
- Lint/format: **Ultracite** (Biome)

## Commands (root)

```bash
pnpm dev              # turbo dev — all dev tasks the repo wires up
pnpm build            # turbo build
pnpm lint             # check:agent-instructions → check:invariants → turbo run lint → ultracite check
pnpm fix              # ultracite fix --unsafe
pnpm check-types:cold # concurrency=1 — use on a cold run (no tsbuildinfo) or low-RAM machine; builder tsc peaks ~6–8 GB cold
pnpm check-types      # turbo run check-types --concurrency=2 — always use this, not bare `pnpm turbo check-types`
                      # (bare turbo runs 10 tsc in parallel, ~4 GB each for packages importing database/business → swaps/freezes the machine)
pnpm test             # turbo run test --concurrency=2 — 2 suites × 4 vitest threads (VITEST_MAX_WORKERS); 50% ran 6×4 = 24 threads on a 12-core Mac
pnpm test:coverage    # turbo run test --concurrency=2 -- --coverage
pnpm sync:agent-instructions   # regenerate the .devin/ + .github/ invariant mirrors
pnpm check:circular   # madge circular deps
pnpm check:unused     # knip
```

Targeted examples:

```bash
pnpm --filter builder dev
pnpm --filter worker dev
pnpm --filter realtime dev
pnpm --filter chatbotx dev:cli
pnpm --filter chatbotx-mcp dev:mcp
pnpm --filter @chatbotx.io/database db:studio
```

Database migrations and setup (typical):

```bash
pnpm --filter @chatbotx.io/database db:migrate
pnpm --filter @chatbotx.io/database db:setup   # migrate + seed when applicable
pnpm --filter @chatbotx.io/database make:migration <name>
```

## Local infrastructure

- **Docker Compose** provides PostgreSQL, Redis, object storage, MailHog, Adminer, and RedisInsight services. See `docker-compose.yml` and project docs.
- Copy **`.env.example`** → **`.env`** (or per-app env as documented). Never commit secrets.

Optional CodeGraph code index for AI editors: setup in `docs/developer/codegraph.md`.

## Where to change what

### Builder (Next.js app)

- **Feature modules** live under `apps/builder/src/features/<feature-name>/` with optional `actions/`, `api/`, `queries/`, `schema/`, `components/`, etc. (server actions, oRPC handlers, Zod, queries).
- **Pages:** `apps/builder/src/app/...` — async Server Components; `params` / `searchParams` are **Promises** (Next.js 16 / React 19 style).
- **oRPC:** RPC + OpenAPI from the builder; auth stacks and middleware live around `apps/builder/src/orpc.ts` and `apps/builder/src/middlewares/`. Feature APIs often colocate under each feature’s `api/` folder.
- **Public / unauthenticated routes:** implement as route handlers under `app/`, and add the prefix to `PUBLIC_ROUTES` in `apps/builder/src/lib/public-routes.ts` (read by `proxy.ts`) so middleware does not force sign-in.
- **Client-side server data:** TanStack Query via `@/lib/orpc/query` (`orpc.<router>.<proc>.queryOptions()`); zustand `provider/` stores are for client-only state. See `feature-scaffold` skill.

### API surface

- Prefer existing **oRPC** patterns (`authorizedAPI`, workspace token APIs, zod input/output, OpenAPI `.route()` metadata). Extend routers by composition; avoid ad-hoc REST unless the codebase already does.

### Database

- Schema and migrations: **`packages/database`** (Drizzle). Use the **drizzle-database** skill in `.agents/skills/drizzle-database/SKILL.md` for migrations and query patterns.
- **Migration safety:** Never run or apply `db:migrate` automatically. Generate and inspect migration SQL when needed, then wait for explicit user approval before applying it. This applies even when a plan lists `db:migrate` as a verification step.
- **Drift guard:** `db:check-drift` (run by `pnpm lint`) fails when `src/schema` and the migration snapshots disagree.
- **Database-backed tests (opt-in):** `pnpm --filter @chatbotx.io/database test:db` (one file: `test:db:parallel <file>`); they skip themselves under plain `pnpm test`.
- **A drizzle `.default()` is not proof of a database default.** 19 columns have a TypeScript default but no database default; they are pinned in `packages/database/__tests__/integration/schema-default-parity.test.ts`, and every insert path for one of them must write the value explicitly.

### Workers & queues

- Job types and queues: **`packages/worker-config`** and **`apps/worker`**. Use **worker-development** skill when adding consumers or schedulers.

### Channel integrations

- **New or changed channels:** `integrations/<channel>/` and the **integration-channel** skill. Respect webhook send/receive patterns already used by sibling integrations.

### Business logic

- Any DB read/write from app code, a new service method, or shared validation/cache/event logic: **`packages/business`**. The chain is `action | API handler → service → repository → DB` — app code calls a service, never `db` directly. Use the **business-data-access** skill.

### Dependencies

- Add deps with **`pnpm add <pkg> --filter <workspace>`**. Versions shared across workspaces live in the `catalog:` block of `pnpm-workspace.yaml` (reference as `"<pkg>": "catalog:"`); bump them there, not per package. Import internal packages via their **`exports`** (e.g. `@chatbotx.io/database/client`).

## Project-specific AI guidance

- **Rules (always apply):** `.agents/rules/` — `data-access.md` (no direct `db` in app layer), `git.md` (commit/PR/staging), `no-dynamic-import.md` (dynamic `import()` breaks the tsdown build — applies to `packages/*`, `integrations/*`, `apps/{worker,cli,mcp-server,javascript-executor}`; allowed in `apps/builder`).
- **Per-tool rule mirrors:** `.devin/rules/chatbotx.md` and the ChatbotX section in `.github/copilot-instructions.md` receive generated copies of the shared invariants below. **This file (`AGENTS.md`) is canonical**; run `pnpm sync:agent-instructions` after changing them.
- **Agent skills (detailed runbooks):** `.agents/skills/<name>/SKILL.md`. Read the skill for a task **before** writing code for it. The canonical task → skill routing table is in `CLAUDE.md` ("Skill → task mapping") — it is the single inventory; do not maintain a second list here.
- **Specialist subagents:** `.claude/agents/` — `invariant-guard` (post-edit invariant check), `rag-eval` (retrieval/tenant scoping), `incident-responder` (prod triage). General reviewers/planners come from the `~/.claude/` global set.
- **Test placement:** use `<workspace>/__tests__/` for app/package/integration-level tests, especially tests covering actions, routes, API behavior, cache behavior, worker behavior, or multiple feature boundaries (e.g. `apps/builder/__tests__`, `apps/worker/__tests__`, `packages/sdk/__tests__`, `integrations/messenger/__tests__`). Use colocated `src/**/__tests__` only for narrow unit/component tests clearly owned by that module.
- **Quality bar:** Run `pnpm lint` (and typecheck scripts for touched packages) before considering work done. Keep changes scoped to the requested behavior.

## Key invariants for AI agents

One line each; the full text (reasons, file paths, edge cases) is in `docs/agents/invariants.md`. Read the matching entry before changing code on that surface.

<!-- BEGIN GENERATED: SHARED-INVARIANTS -->
1. **Triple-d middleware names** — `workspaceAuthorizedMidddleware` and `workspaceTokenAuthMidddleware` have three `d`s (a typo kept for backward compat). Use these exact names.

2. **New table → two edits in `relations/index.ts`** — import the relations file AND spread it into the `relations` object (lint-checked).

3. **`ChannelType` cascade** — adding a value to `channelTypes` (`packages/utils/src/channel.ts`) breaks every `Record<ChannelType, ...>`; grep `Record<ChannelType` and fix all hits.

4. **Bind `bindArgsSchemas` actions** — pass them to `useHookFormAction`/`useAction` as `.bind(null, workspaceId)`.

5. **New workspace package** — link it with `CI=true pnpm install --no-frozen-lockfile` (without `CI=true` it hangs on a TTY prompt).

6. **No-input actions** — call `execute()` with no arguments, not `execute({})`.

7. **i18n is mandatory** — every user-facing string goes through `useTranslations()`; check `apps/builder/messages/en.json` → `fields.*` before adding a key.

8. **Drizzle only** — `docs/tech-stack.md` is authoritative; any Prisma reference is stale (lint-checked).

9. **The chain is `action | API handler → service → repository → DB`** — code in `apps/` and `integrations/` never imports `db` (lint-checked); it calls a service in `packages/business/`. The public and private paths for one resource call the same service method, passing the caller's scope as plain data. See `.agents/rules/data-access.md`.

10. **White-label tenancy** — derive a new workspace's `tenantId` from its owner via `workspaceService.resolveWorkspaceTenant` (a reseller owner gets their tenant or root by the server-resolved host), never from client input; `User` email is unique per tenant. See `docs/tenancy.md`.

11. **Cloud signup writes a bootstrap `UserQuota` trial row** (`ensureBootstrapPlan`) before `publishEntitlements`, so a new cloud user always has a quota row.

12. **Quota is single-source** — the owner's `UserQuota` row is the tenant pool; extend `UserQuotaService`, never add a separate counter table.

13. **Keep client method binding** — wrap instance methods in an arrow (`get: (endpoint, options) => client.get(endpoint, options)`), never pass `client.get` bare.

14. **Trial-expired workspaces are read/delete-only** — actions that must still work after expiry (delete, disconnect, cancel) use `workspaceActionClientAllowExpired`.

15. **Workspace-scoped workers use `withBlockedOwnerGuard`** — a blocked owner is a bare `return`, so the job neither retries nor dead-letters.

16. **New flow node type** — register its schema in every node map (`flowVersionSchema`, `allNodesConfig`, `allSteps`, `viewerNodeTypes`, `analyticsNodeTypes`); a miss fails silently. Reuse `flowVersionSchema`/`publishFlowSchema`, never hand-list node schemas.

17. **One table, several `FolderType`s** — thread the discriminator into `FolderService.changeFolder`'s where-clause, as Keywords (`AutomatedResponse`) does.

18. **Channel visibility (`Tenant.hiddenChannels`) is a UI gate, not authorization** — gate through `resolveChannelPolicy`/`requireVisibleChannel` keyed by the workspace's tenant (not its owner), and keep already-connected channels visible.

19. **Support access is a synthetic membership** — every membership gate routes through `resolveWorkspaceAccess`; it never writes a `WorkspaceMember` row. See `docs/support-access.md`.

20. **Structured logging** — server code logs through the pino logger, never `console`, and logs errors as `{ err: error }` (lint-checked).

21. **TanStack Query mutations invalidate** — every create/update/delete/toggle/move calls the resource's invalidator (or `setQueryData`) before `router.push`; `router.refresh()` does not touch the query cache.

22. **`ContactInboxPost` has no FK and is partitioned by `workspaceId`** — delete through `contactInboxPostService`, filter every query by `workspaceId`, and hold the workspace purge guard on writes.

23. **Agent-first: every feature ships a public API** — each new feature or operation, including result-returning ones (link, preview, test run, stats, export, AI generation), adds a procedure to `features/<x>/api/public.ts` first, then the UI; both call the same function. Then run the `cli-mcp-docs` skill. Exemptions are listed in the full reference.
24. **Workspace purge must stay bounded** — index new FKs, audit high-volume purge paths, and use bounded child-before-parent drains. Read `.agents/skills/workspace-purge/SKILL.md`.

25. **Keep Node-only code out of builder router imports** — split it into a server-only package subpath; Edge instrumentation traces the full router graph. See `apps/builder/__tests__/edge-instrumentation-graph.test.ts`.

26. **`User.connectionAuthorizations` is a secret column** — the encrypted backup of each user's latest provider authorization, kept independently of `Connection`/channel rows. Every `User` read that reaches a client, cache, log or `ctx` goes through `userColumnsWithoutSecrets` (`UserModel` omits the column); never declare it in better-auth `additionalFields`; write only through `userService.recordConnectionAuthorization`; guarded by `packages/database/__tests__/user-secret-projection.test.ts`.

27. **Every resource a user builds has a template decision** — declare `TOOL_TEMPLATE_COVERAGE` for a new Tools card, classify every column of a template-copied table in the adapter map, and keep shared `insertInTx`/`deleteInTx` cores; see `template-integration`.

28. **Derive the conversation kind** — `direct` / `comment` / `review` come from `conversationKindOfSource` (TS) and the `isDirect|Review|CommentConversationSql` predicates (SQL); never test `sourceId` by hand (lint-checked).
<!-- END GENERATED: SHARED-INVARIANTS -->

## Git conventions

See **`.agents/rules/git.md`** for the full canonical rules (commit format, branch naming, staging, PRs, changelog).

## Docs and support links

- Human-facing docs: [chatbotx.io/docs](https://chatbotx.io/docs) (including Quick Start).
- Tech stack details: `docs/tech-stack.md`
- Architecture decisions: `docs/adr/`
- Broadcast audience (direct-chat-only default, reaching contacts without one by chat history with **Last interaction**, moving back to draft, the broadcasts a contact was sent: `contacts.listBroadcasts` with search and keyset paging): `docs/broadcasts.md`
- Messaging scaling runbook: `docs/scaling-messaging.md`
- Request flow diagrams: `docs/request-workflow.md`
- White-label tenancy model: `docs/tenancy.md`
- Connect links, account API tokens (`cbx_acc_`) and the workspaces API (agency onboarding: one private workspace per client by API, a login-free durable OAuth link, exactly-once consume at commit, signed callbacks, retention, product assumptions, acceptance checklist): `docs/connect-links.md`
- Workspace API tokens (hashing, scopes, `{{api_key}}` default token): `docs/developer/workspace-api-tokens.md`
- Conversions (the Conversions section: Overview, Events, Sources, Destinations; event history and daily stats storage and retention, prune gates and scheduled jobs, de-dup and idempotency rules, permissions, the full public API with operation keys, errors and limits, known limits, deploy notes): `docs/conversions.md`
- Ads (Beta) section (`/ads/*`: Overview, per-ad statistics, Click-to-Message Ads, Leads, Conversions and Connections pages; member permission `ads`; reporting sources and failover, ad report snapshots with the 366-day / 10,000-row / 8 MiB limits, throttle gates and stale serving, report states, Meta Ads OAuth on `ConnectSession`, Graph v27.0, releasing only `ads_management` / `ads_read` on disconnect when no other connection of that Facebook user still needs them and the `facebookUserId` backfill, `Tenant.hiddenFeatures`, old-URL redirects, public API `ads.getAdPerformanceReport` and siblings with the `ads` / `adsAdmin` scopes, known Beta limits, deploy notes): `docs/ads.md`
- Ads conversion tracking (CTWA/CTM/CTID, rules vs Trigger actions, CAPI, per-click ad touch history): `docs/ads-conversion-tracking.md`
- Google Ads Click-to-Message conversion tracking (gclid/gbraid capture, Connection-engine OAuth, Data Manager API delivery, dedup, state machine, statistics dashboard, read-only public API, ops runbook): `docs/google-ads-conversion-tracking.md`
- Google Ads conversion options for admins (dedup mode, conversion time, consent, legacy differences): `docs/google-ads-conversion-options-admin-guide.md`
- Trigger sequence actions (`addSequence` / `removeSequence`: shape, no sequence events, template behavior) and trigger loop protection (non-emitting actions, per-trigger-per-contact run circuit breaker, blind spots), and post-comment events (`contactCommentedOnPost` / `contactFirstCommentedOnPost`: Messenger + Instagram, conditions, first-claim and Redis dedupe, run-scoped `{{post.*}}` / `{{comment.*}}`, templates): `docs/trigger-actions.md`
- Telegram Business (a bot replying from the owner's personal account: `business_message` routing, owner echoes, `business:<id>` / `bot` reply route on the DM conversation, webhook re-registration, 24-hour reply window): `docs/telegram-business.md`
- Bot block trigger events (`contactBlockedBot` / `contactUnblockedBot`: Telegram `my_chat_member` source, existing contacts only, retry dedupe, re-registering older bots' webhooks with `backfill:telegram-webhooks`): `docs/bot-block-trigger-events.md`
- Comment automation (all channels): `docs/comment-automation.md` (skill: `.agents/skills/comment-automation/`)
- Posts (post analytics: sparse daily snapshots `ChannelPostMetricDaily`, baseline/unknown-vs-zero rules, coverage, best posting times, retention; list posts that exist on inbox channels, topics, per-post comment settings, post sync engine, comments and exports, publishing with inbox tokens (TikTok via its own login), destination states, reconnect fan-out, posting schedule, public API): `docs/posts.md`
- Zalo personal channel (a personal Zalo account via the unofficial `zca-js` Zalo Web client: QR login driven by the worker, encrypted session, per-channel proxy list (test, moving to the next working proxy, scheduled retry when all are dead, Reconnect, required for old message sync), listener supervisor with Redis leases, echo dedup, Find/Add ZaloUser and friend-request flow steps, public API, risks): `docs/zalo-personal.md`
- LINE channel (Messaging API setup, webhook + signature, reply vs push and monthly quota, token refresh, flow-step mapping, ops runbook, open items): `docs/line.md`
- Push notifications (Expo Push Service, device tokens): `docs/push-notifications.md`
- Enterprise licensing (offline Ed25519 license keys): `docs/licensing.md`
- Platform support access (super admin opening any workspace): `docs/support-access.md`
- Resource deletion log (durable who/where/when trail for deleting a workspace or a channel: `ResourceDeletionLog` table, pending/completed/canceled lifecycle, purge completion, pre-existing-request recovery, no-index trade-off, adding a resource type): `docs/resource-deletion-log.md`
- Account deletion (request lifecycle, authentication revocation, worker purge, and migration approval): `docs/account-deletion.md`
- Leaderboards (ranking campaigns: scoring sources, Postgres/Redis split, partitioned score history, ops): `docs/leaderboard.md`
- Automatic Customer Scan (contact import by scanning channel conversation history; shares the `CoexistSyncRun` table via a `type` discriminator): `docs/contact-scan.md`
- Contact Sync (silent background import of contacts, tags and custom fields from an external source such as AhaChat: provider adapters, signed shared-key export with no per-page token, pages detected by channel + page id, one live run per workspace, 4-hour menu cooldown, import at page connect with a durable history follow-up, fill/overwrite merge, mappings, chunk/lease contract, key rotation, public API): `docs/contact-sync.md`
- Ecommerce orders, vendors, store settings and web shop (order lifecycle, money/currency rules, order numbering, stock locking, vendor rules, open-hours schedules, shop token and `/shop` pages, cart and checkout, discount codes, store trigger/webhook events, abandoned carts, product collections, product search by message, sales analytics, purchase contact filters, WhatsApp cart → CHECK OUT, order notifications, Stripe/PayPal online payments (Stripe Connect, payment deadline, refunds), public API): `docs/ecommerce.md`
- WhatsApp connect (same-tab embedded signup, reconnect and CAPI sessions, callback relay, deploy and troubleshooting): `docs/whatsapp-connect.md`
- WhatsApp payment requests (Pix, Boleto, payment link and one-click payment buttons for Brazil: templates, `templateParams` keys, the channel's Pix-with-redirect setting, pre-send guard, inbound `payment_method` confirmation, what is out of scope): `docs/whatsapp-payment-requests.md`
- WhatsApp Flow media uploads (PhotoPicker / DocumentPicker answers: download and verification, storage, `FlowResponseFile`, saving file links to custom fields, API): `docs/whatsapp-flow-media-uploads.md`
- Shopify store source (mirroring a Shopify store's products, variants, stock, discount codes and orders: connect with a token or Dev Dashboard client credentials, webhook + sync jobs, order status mapping and contact linking, Web Checkout permalink vs In-App `orderCreate`, read-only guards, public API): `docs/shopify.md`
- WooCommerce store source (mirroring a WooCommerce store over its REST API: connect with Consumer key/secret, signed webhooks + sync jobs, product/variation/coupon mapping, order status mapping and contact linking, Web Checkout via a pending order's payment page vs In-App cash-on-delivery, shared `externalStoreManaged` guards and `externalCheckoutMethod` settings, public API): `docs/woocommerce.md`
- Product messages (`sendProducts` flow step: sendable products, per-channel display rules, WhatsApp catalog payloads, adding a channel): `docs/product-messages.md`
- WhatsApp Conversation Routing (thread control with Meta AI / other partners: webhook backfill, send gate, handover, archive release): `docs/whatsapp-conversation-routing.md`
- WhatsApp Business-app echoes (`smb_message_echoes`: messages, edits and revokes the business makes in the Business app reach the inbox live, echo types, identity rules, deploy order): `docs/whatsapp-business-app-echoes.md`
- Inbound Webhooks (external systems POST JSON to a tokenised URL → find/create a contact on a chosen inbox, map payload values, run trigger actions; outbox/claim/lease processing, per-channel inbox identifiers, request log, public API): `docs/inbound-webhooks.md`
- Working Hours (agent schedules, waiting-window state machine, response time and first response time within working hours, `agent:replied` analytics pipeline, public API): `docs/working-hours.md`
- Messenger welcome message flows (publish/rename/delete sync of a flow's starting step to Meta Click-to-Messenger welcome flows, ad-locked behavior, table/jobs/lock): `docs/messenger-welcome-message-flows.md`
- Contact touchpoints ("Opted In through" in the inbox contact panel: a derived feed of how a contact came in and which tools they took part in, thirteen kinds with one rule each, exact counts, no scan cap, keyset order `(occurredAt, kind, resourceKey)`, live-view semantics, MagicLinkStat contact index, public `contacts.listTouchpoints`, adding a kind): `docs/contact-touchpoints.md`
- Orders created in a channel's own inbox (Meta Business Suite: recognition from the `shares` edge, stored message and `channelOrderCreated` activity, contact filter, trigger and webhook event, history sync and its fallback, limits, reusing it for another channel): `docs/channel-orders.md`
- Contact activity store (channel-agnostic activity tables, eleven activity-backed contact filters, since-tracking semantics, bounded counts, kill switches, ops runbook): `docs/contact-activity.md`
- Short personal tool links (`/lb/`, `/mg/`, `/ma/<code>` on `NEXT_PUBLIC_SHORT_LINK_URL`, `{{leaderboard_code:<id>}}` / `{{minigame_code:<id>}}` / `{{mini_app_code:<id>}}`, `ShortLink` table, redirect with a token minted at click time, lifetimes, fallbacks, old links): `docs/short-links.md`
- Templates (creating, sharing, what an install copies, folders and list order, warning audiences, View Analytics, updates, uninstall, public API, deploy notes): `docs/templates.md`
- Templates regression testing (rule → test map, public-API end-to-end script `scripts/templates-e2e.mjs`, manual UI checklist): `docs/templates-testing.md`
- Inbox translation (two-way AI translation of direct text: on-view inbound only, 10 s outbound wait and a failed translation is never sent, per-conversation language, shared `aiAgent` queue, privacy and cost, public API/CLI/MCP, data lifecycle): `docs/inbox-translation.md`
- AI Platform and AI credits (the virtual `aiPlatform` provider on a root or reseller key: key chosen by `Workspace.tenantId` with no reseller→ChatbotX fallback, `free` when owner = key owner, model availability and cost prices in `PlatformAiModel.isEnabled` and `PlatformAiModel.pricing`, pricing (1 credit = $0.001, `Tenant.aiCreditMarkupBps`, round up once), `UserQuota.aiCreditLimit` written only by enterprise and `aiCreditUsed` only by OSS, the charging middleware (credit check once per run, charge per successful call, masked errors), `PlatformAiUsageDaily` and its 400-day purge, one embedding model per AI file / conversation source (`embeddingModelKey`, `embeddingOutdated`, 402 `aiPlatformCreditsExhausted`), public `aiPlatform.get` / `aiPlatform.update`, admin/reseller pages, the real-provider smoke script, known limits): `docs/ai-platform.md`
- Tags (color column and its validation/template rules, the Inbox composer tag grid and its per-tag request queue): `docs/tags.md`
- Inbox conversation filters (`conversations.list` filters on existing data: `kind`, `replyState` and `order=waitingLongest`, `resolution`, contact tags all/any/exclude/untagged, `inboxIds`, `assignedIds`, linked orders and statuses, `postIds` / `excludePostIds`; the marker filters (phone, private reply, order mark, livestream source, AI state / bot pause), the date filter (`dateField` created / updated, hour window), the source filters (posts including messages from comments, ads, website) and `conversations.listWebsiteSources`; 422 rules, id resolution per workspace, order-aware cursor, legacy equivalences and deprecations, live-view caveat, how each predicate runs; marking and unmarking an order, reopening an archived conversation on a new customer message, the Tasks item; the conversation and contact markers the filters read: writers, retry rules, private-reply marker, bot pause reasons, `firstCustomerMessageAt` backfill and release order): `docs/inbox-filters.md`
- Inbox filters testing (commands for every test layer of the inbox filters: unit, `test:db`, the API script, the Playwright browser suite with its fixtures, local stack and per-platform screenshot baselines, why the browser suite runs locally only (no CI job), and the checks only a person can make): `docs/inbox-filters-testing.md`
- Inbox participants (who replied in a conversation: `ConversationParticipant.lastRepliedAt`, what counts as a reply, `sentByUserId` stamp and `resolveMessageAuthorUserId`, the two `recordReply` call sites, `recentParticipants` and `conversations.listParticipants`, reuse of `messageCreated` realtime, no backfill): `docs/inbox-participants.md`
- Inbox attachments (sending files from the Inbox composer and the public API: paste, paperclip and File Manager picks, up to 10 files, per-conversation browser drafts and the recovery notice, upload on Send to a temporary place then a final object per sent file, size and format limits per channel from `inbox-attachment-rules.ts`, splitting into parts and what a failed part does, private replies as one part, TikTok image check cached one day, Zalo OA GIF, `messages.createAttachmentUpload` then `attachments` with `attachmentUploadInvalid` reasons, File Manager server-side 50 MB check, security, draft privacy, the storage lifecycle rule on `tmp/` to set per environment): `docs/inbox-attachments.md`
- Failed outgoing messages (kept with `sendError` only for a member's Inbox send; every other failed send — API/CLI/MCP, automations, broadcasts — is removed with a `messageRemoved` realtime event and logged to the Error Log; `sendFrom: "inbox" | "api"`, `sentFromInbox` stamp, `settleFailedOutgoingMessage`): `docs/failed-outgoing-messages.md`
- Email channel (SMTP inbox as a two-way channel: threading identity, send/flow support, IMAP polling cursor and fairness, inbound-parse webhooks for SendGrid/Mailgun/Postmark/Brevo, loop protection, size caps, setup guide): `docs/email-channel.md`
- Messaging window (when a manual send is allowed: per-channel policy table, `resolveMessagingWindow` states, early gate in `sendOutgoing` and worker last-line gates, `messagingWindow` on `contactInboxes[]`, UI and mobile notes): `docs/messaging-window.md`
- Pipelines (CRM kanban boards: data model, access scope/ACL, mutation engine and post-commit effects, locking order, queued stage deletion, keyset cursors, manual card order (`position`, placement rules, respace, `moveItem` before/after/placement), caching policy, pipelineItem* events/webhooks/realtime, Pipelines flow step, `pipelineItem` contact filter, `{{pipelines.*}}` variables, templates, public API/CLI/MCP, analytics, limits): `docs/pipelines.md`
- Meta Business Agent (Meta's AI answering on a WhatsApp number: channel policy map, member-view/superAdmin-write permissions, status values and setup checklist, public API `metaBusinessAgent.*` and its error codes, business-info clear semantics, overview cache and locks, test chat budget, store connection state machine, issued `cbx_agt_` token and the `external-agent/v1` routes, connector cleanup job, lazy take-back, knowledge files, websites, connections and tools, test numbers, behaviour, usage limits, reply watch, setup panel, deploy notes, troubleshooting; UI copy table): `docs/meta-business-agent.md`
- Reviews (Facebook Page recommendations and the comments under them as inbox conversations: the `Review` anchor, `reviews.list` / `get` / `reply`, `kind=review`, which inbox a reply uses, the errors, member scope, the worker's last line, indexes, the ingestion webhook, rollout and rollback runbook): `docs/reviews.md`
- Voice channel (phone calls through Twilio and AudioCodes LiveHub: IVR-style Default Reply, keypad menus and Get User Data answers, Twilio number connect/restore and SIP trunk refusal, call lifecycle and auto hang-up, caller-gone semantics, signature validation and `webhookBaseUrl`, Redis `voice:call:*` / `voice:active:*` session store, `voiceChannels.*` public API, known gaps): `docs/voice.md`
- SMS channel (Twilio: one Messaging Service per workspace and Twilio account, connect/disconnect and reason codes, per-contact `smsOptIn` consent with its three writers and STOP/START/21610 handling, the early `SMS_OPT_IN_REQUIRED` gate and the worker last-line gate (broadcast "skipped" vs Error Log), signature check and `webhookBaseUrl`, frozen-workspace behaviour, MMS limits, Virtual Phone test recipe, `smsChannels.*` public API): `docs/sms.md`

When unsure, search the codebase for an existing feature that resembles the request and mirror its structure, imports, and error-handling style.

<!-- CODEGRAPH_START -->
## CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. If it's listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.

If there is no `.codegraph/` directory, skip CodeGraph entirely — indexing is the user's decision.
<!-- CODEGRAPH_END -->
