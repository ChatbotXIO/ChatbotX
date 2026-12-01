# Meta Business Agent

Meta Business Agent (MBA) is Meta's own AI that answers customers on a business's WhatsApp number from the business info, FAQs, instructions and (optionally) live store data the business gives it. ChatbotX does not run the AI: it sets the agent up at Meta, lets the owner try it, turns it on and off, and keeps the inbox working while Meta AI holds a conversation.

- Builder: **Channels → WhatsApp → (number) → Meta AI agent** (`/space/{workspaceId}/whatsapps/{id}/meta-business-agent`). Every member sees it; only `superAdmin` can change anything.
- Public API: `metaBusinessAgent.*` (scope `integrations`, 18 procedures). Every UI action has a procedure, so an agent can set up, test and switch it on end to end; the CLI and MCP expose it automatically.
- Code: vendor client `integrations/meta-business-agent/`, service `packages/business/src/meta-business-agent/`, credential service `packages/business/src/external-agent-connector/` and `external-agent-catalog/`, tables `ExternalAgentConnector` + `ContactInbox.threadPreviousOwnerRole` (`packages/database`), API `apps/builder/src/features/meta-business-agent/`, Meta-facing routes `apps/builder/src/app/api/external-agent/v1/`, worker `apps/worker/src/default/handlers/external-agent-connector-cleanup.ts` and `apps/worker/src/integration/handlers/ai-agent-take-back-due.ts`.
- Design sources (what the UI was built from): `docs/meta-business-agent/mockups/`.

## Channels

One policy map decides which channels have the agent: `META_BUSINESS_AGENT_CHANNEL_POLICIES` in `packages/utils/src/channel.ts`. Today it holds `whatsapp` only (`{ supportsStoreConnection: true }`).

- The agent is addressed by **inbox id** (`/v1/inboxes/{inboxId}/meta-business-agent/*`; get the id from `whatsappChannels.list`, field `inboxId`).
- An inbox of another channel: `get` answers status `notSupported` (no throw); every other procedure answers 404 `notFound`. So does an inbox of another workspace.
- The Meta token is the channel's own (`IntegrationWhatsapp.auth.tokens.accessToken`), with no fallback to another token. A 401/403 from Meta that is not about the Terms of Service becomes `noAccess` ("Reconnect WhatsApp").
- **Adding a channel:** one entry in `META_BUSINESS_AGENT_CHANNEL_POLICIES`, one adapter in `packages/business/src/meta-business-agent/adapters/` (resolves the inbox to `{ entityId, accessToken }`; registered in `adapters/index.ts`), one tab route in the channel's settings. Shared code never names a channel. The lazy take-back (below) also needs the channel's thread-control rows to exist.

## Permissions

| Who | Can |
|---|---|
| Any workspace member (builder) | Read everything: overview, business info, FAQs, instructions, store connection |
| `superAdmin` (builder) | All writes: set up, edit, connect/disconnect the store, test chat, turn on/off |
| Workspace API token, scope `integrations` | The 18 public procedures. A `read_only` token may only use the GETs (it is limited to GET and HEAD) |
| Trial-expired workspace | `disable` and `disconnectStore` still work (they are `DELETE`, AGENTS.md invariant 14); setup, edits, test chat and `enable` are blocked |

The builder enforces this on the server (private procedures use `workspacePermissionMiddleware("superAdmin")` on every write), not only by hiding buttons. The WhatsApp tab layout lets members see only this tab; the other eleven WhatsApp tabs sit in the `(admin)` route group and stay `superAdmin` (see `docs/developer/workspace-permission-guards.md`).

## Status and the checklist

`get` never throws for a state of the number; it returns one of these `status` values:

| `status` | Meaning | What the user does |
|---|---|---|
| `notSupported` | The inbox's channel has no agent | Nothing |
| `unavailable` | Meta says the number is not eligible; `unavailableReason` is Meta's text (e.g. some countries) | Nothing; show the reason |
| `termsRequired` | The business owner has not accepted Meta's terms (HTTP 403 mentioning the Terms of Service) | Accept them in WhatsApp Manager |
| `noAccess` | The channel's token lacks permission (401/403, not terms) | Reconnect WhatsApp |
| `notSetUp` | Eligible, no agent yet (`settings` is empty) | `setup` |
| `off` | Agent exists, rollout switch off | Fill the checklist, test, `enable` |
| `live` | Switch on, audience everyone | `disable` |
| `liveForTestNumbers` | Switch on, audience limited to test numbers | `enable` again to open it to everyone |

A temporary Meta failure on `get` is not a status: it is 429 `metaBusinessAgentRateLimited` (with `Retry-After`) or 502 `metaBusinessAgentUnavailable`.

`checklist` is `null` until the number has an agent, then four items. The **done** rule has one source (`CHECKLIST_ITEM_DONE` in `packages/business/src/meta-business-agent/schema.ts`; the UI imports it from the client-safe subpath `@chatbotx.io/business/meta-business-agent/schema`):

| Item | Done when |
|---|---|
| `businessInfo` | at least one field is filled |
| `faqs` | at least one FAQ |
| `instructions` | at least one instruction is `active` (in review and blocked do not count: Meta is not using them) |
| `storeConnection` | status is `connected` (optional for the agent to work, but counted in the "n of 4") |

## Public API

Base `/v1/inboxes/{inboxId}/meta-business-agent`, scope `integrations`, tag Integrations. The private (builder) router mirrors all 18 with the permissions above. HITL is the MCP confirmation policy (`mcpSpec`); "inferred" means it follows from the method.

| Procedure | Method and path | Notes | HITL |
|---|---|---|---|
| `get` | `GET ` (base) | Status + checklist, cached 30 s | none |
| `setup` | `POST /setup` | Onboards the agent at Meta; idempotent. Returns the overview. If Meta is still preparing, the status stays `notSetUp` for a moment | confirm_diff |
| `getBusinessInfo` | `GET /business-info` | | none |
| `updateBusinessInfo` | `PATCH /business-info` | At least one of `description`, `openingHours`, `address`, `email`, `paymentMethods`, `deliveryAndShipping`, `returnPolicy`, `howToOrder` (string up to 2000, or `null` to clear). Omitted fields keep their value | confirm_diff |
| `listFaqs` | `GET /faqs` | | none |
| `createFaq` | `POST /faqs` (201) | `question` up to 500, `answer` up to 2000 | confirm_diff |
| `updateFaq` | `PATCH /faqs/{faqId}` | **The id may change**; use the returned one. Empty patch is rejected | confirm_diff |
| `deleteFaq` | `DELETE /faqs/{faqId}` (204) | Already gone counts as success | confirm_destructive |
| `listInstructions` | `GET /instructions` | `reviewStatus`: `active`, `inReview`, `blocked` | none |
| `createInstruction` | `POST /instructions` (201) | `name` up to 64, `whenToUse` up to 1024, `instructions` up to 20000. May come back `inReview` | confirm_diff |
| `updateInstruction` | `PATCH /instructions/{instructionId}` | Any of the three fields; the id may change | confirm_diff |
| `deleteInstruction` | `DELETE /instructions/{instructionId}` (204) | | confirm_destructive |
| `getStoreConnection` | `GET /store-connection` | Also queues cleanup for an abandoned connect | none |
| `connectStore` | `PUT /store-connection` | Needs at least one visible product. Slow (tens of seconds) | confirm_outbound (sends a token to Meta) |
| `disconnectStore` | `DELETE /store-connection` (204) | Token stops working at once | confirm_destructive |
| `sendTestMessage` | `POST /test-messages` | `message` up to 1000, optional `conversationId` from the previous reply | confirm_outbound |
| `enable` | `PUT /enabled` | Turns the agent on for everyone | confirm_diff |
| `disable` | `DELETE /enabled` (200, returns the overview) | | confirm_destructive (inferred) |

Every write also takes the usual idempotency header. Path ids for FAQs and instructions are limited to `A-Za-z0-9_-` (up to 128 characters) and are checked before any Meta call.

### Instruction names

Meta requires an instruction title to match `^[a-z0-9]+(-[a-z0-9]+)*$` (at most 64 characters), so the `name` you send is normalized (`normalizeInstructionName`): accents removed (`đ` becomes `d`), lowercased, runs of other characters become one `-`, trimmed, cut to 64 without a trailing `-`; empty becomes `instruction`; a name already used on the number gets `-2`, `-3`, ... within 64 characters. The response returns the normalized `name`, for example `Hoàn tiền / Đổi trả` becomes `hoan-tien-doi-tra`. Renaming keeps the id unless Meta returns a new one.

### Errors

Every failure is a named error; Meta's raw body is never returned (it goes to the log with its trace id).

| `code` | HTTP | When | Raised by |
|---|---|---|---|
| `notFound` | 404 | Unknown inbox, other workspace, unsupported channel | all |
| `metaBusinessAgentTermsRequired` | 409 | Meta wants the terms accepted | all |
| `metaBusinessAgentNoAccess` | 409 | Meta refused the token (reconnect) | all |
| `metaBusinessAgentNotSetUp` | 409 | A write before `setup` | all |
| `metaBusinessAgentBusy` | 409 | Another change holds the lock; `Retry-After: 2` | all |
| `metaBusinessAgentRateLimited` | 429 | Meta rate limit; `Retry-After` from Meta (60 s if none) | all |
| `metaBusinessAgentUnavailable` | 502 | Meta timed out, 5xx or an unreadable answer | all |
| `metaBusinessAgentContentRejected` | 422 | Meta refused the content (for example personal data in an instruction); the message carries Meta's reason, redacted and capped at 300 characters | writes |
| `metaBusinessAgentOutcomeUnknown` | 409 | A create/update may or may not have been applied and could not be matched; check the list, never resend blindly | writes |
| `metaBusinessAgentBusinessInfoReset` | 409 | A cleared contact field reset the business info at Meta and the write-back failed; enter the info again | `updateBusinessInfo` |
| `conflict` | 409 | Meta changed the same thing at the same time (after one retry) | writes |
| `metaBusinessAgentPaymentRequired` | 409 | Declared (and translated in the UI) but **not yet detected**: Meta documents no status or text for a missing payment method, so no rule produces it today (see Operations and troubleshooting) | `enable`, `disable` |
| `metaBusinessAgentRoutingSetupRequired` | 409 | Meta Business Agent is not the main responder for the number in Business Suite | `enable`, `disable` |
| `metaBusinessAgentReviewRequired` | 409 | Meta is still reviewing the agent (a settings conflict at Meta) | `enable`, `disable` |
| `metaBusinessAgentStoreEmpty` | 409 | `connectStore` with no visible product | `connectStore` |
| `tooManyRequests` | 429 | The test-chat budget (below) | `sendTestMessage` |

The error map is `possibleErrorsOnMetaBusinessAgent*` in `apps/builder/src/lib/orpc/orpc-error-helper.ts`; the UI turns a code into copy in `apps/builder/src/features/meta-business-agent/lib/error-message.ts`.

## Business info

`PATCH /business-info` reads the current info, merges the patch and writes the whole object. What Meta does, verified live:

- An omitted field keeps its value; `null` is rejected by Meta, so ChatbotX sends `""` to clear a **top-level** field (`description`, payment, delivery, returns, how to order, ...). The API returns `null` for an empty field.
- A `""` inside Meta's `contact_info` (opening hours, email, address) is ignored: those only empty by `DELETE agent_config/business_info`, which empties **everything**. So clearing one of them runs **PUT (merged body, validates it) -> DELETE -> PUT (the same body again)**. The write-back is retried once if Meta answers 409 or the outcome is unknown. If the DELETE or the write-back fails after the reset began, the call fails with `metaBusinessAgentBusinessInfoReset` (409) and the user must enter the info again. A refused DELETE (nothing was reset) fails as a plain error.
- A 409 from Meta on the merge: the info is read again, the original patch re-applied and written once more; still 409 gives `conflict`.

## Caching and locks

- `get` is cached for **30 s** (`meta-business-agent:overview:{inboxId}`, tag `meta-business-agent:{inboxId}`). A miss is **single-flight**: it takes the `overview-load` lock, re-checks the cache inside it and only then calls Meta (at most five Meta calls: eligibility, settings, then FAQs, instructions and business info in parallel). Every write drops the tag (under the same lock, so a load that started before the write cannot store its stale answer afterwards). A cache outage never fails a write.
- Two worker-side readers use the same cache fail-fast (no error ever surfaces from them; an `unknown` answer is never acted on as a yes: the take-back defers and re-checks, see [whatsapp-conversation-routing.md](whatsapp-conversation-routing.md)). Both wait up to 5 s for a load in flight, so a waiter reads the freshly cached answer. Both read the overview cache, the status cache and the failure marker before any query, and re-check the marker inside the load lock, so during a Meta outage an inbox costs about one load per 30 s however many callers queue. They are tri-state: `readDisablement` (per customer message: `disabled` / `notDisabled` / `unknown`) and `readLiveness` (per thread start: `live` / `notLive` / `unknown`). Only a positive answer about the agent is a definite value (no agent, switched off, not eligible, channel not covered, on); a failed or busy read, no access (401/403) and terms not accepted are `unknown`. They read the cached overview when the UI already loaded it; otherwise they load the STATUS only (eligibility + settings, 2 Meta calls, no FAQ, instruction, business-info or connector read) and cache it for 30 s under `meta-business-agent:status:{inboxId}` with the same tag, so a failing knowledge endpoint never affects them and a write drops it. A write drops the remembered failure.
- Writes are serialised per inbox with `distributedLock.runExclusive`; a lock that cannot be taken is `metaBusinessAgentBusy`:

| Lock (`meta-business-agent:{inboxId}:...`) | Held by | Timeout | Wait |
|---|---|---|---|
| `rollout` | `enable`, `disable` | 30 s | 5 s |
| `knowledge` | business info, FAQs, instructions | 30 s | 5 s |
| `store-connection` | `connectStore`, `disconnectStore`, cleanup | 180 s | 5 s |
| `test:{conversationId or new}` | `sendTestMessage` | 90 s | none (busy) |
| `overview-load` | cache miss, invalidation | 20 s | 20 s |

- A create/update whose outcome is unknown (timeout or 5xx after sending) is **never sent again automatically**: while still holding the knowledge lock the list is read and matched on every submitted field (question + answer, or name + when-to-use + instructions). An UPDATE is reconciled only with the target itself or, when the target is gone (Meta may re-create an edited item under a new id), with an item that was not on the number before the write; an item that already existed under another id is never accepted. One match is returned as success, none is 502 `metaBusinessAgentUnavailable`, several, or a list that fails too, is 409 `metaBusinessAgentOutcomeUnknown`. A create also lists first (under the same lock) and returns an item that already carries every submitted field (for an instruction, the submitted slug or any `-N` collision variant of it), because the idempotency middleware (`apps/builder/src/middlewares/idempotency.ts`) releases its key on any error: a retry of a create whose answer and reconciling list were both lost would otherwise post a duplicate or a renamed `-2` copy. Meta documents no per-operation limit for the list calls, and an instruction create already listed.
- `afterRolloutChanged` (for WhatsApp: `syncWhatsappRoutingRoles`, injected through the gateway) refreshes the stored routing roles after enable/disable; a failure there is only logged.

## Turning it on and off

- **enable:** under the `rollout` lock, sets the switch on and the audience to everyone. Meta then takes the routing role for new conversations. Conversations your team is in stay with you.
- **disable:** switches off; Meta returns the routing roles to ChatbotX, so new customers reach the bot at once.
- While Meta AI handles a conversation, flows, keywords and the AI agent pause for it; broadcasts still send.
- **Lazy take-back (decision D1).** Conversations Meta AI still holds when it is switched off are taken back **when the customer next writes**, using the existing `aiHandoverTakeBack` job and thread-control rows. How it identifies Meta AI's threads, the `ai_agent` role, `previousOwnerRole`, the replay of the customer's message to the bot and the limits for threads already in standby are described in [WhatsApp conversation routing](whatsapp-conversation-routing.md) ("Meta Business Agent threads"); they are not repeated here.

## Test chat

`sendTestMessage` talks to the agent as a customer, free and never delivered to anyone. It returns `{ reply, conversationId, quickReplies, handoverReason, noReplyReason }`: pass `conversationId` back to continue the chat; `handoverReason` is `missingInformation` or `other` when the agent would hand the customer to a person.

- Meta call timeout **75 s** (a turn that calls store tools takes 17-23 s; Meta documents no limit for this call, and 75 s stays under Cloudflare's 100 s). No automatic retry.
- Budget **60 messages per hour per workspace + inbox** (below Meta's 500 per hour per number); over it is 429 `tooManyRequests` with `Retry-After`. The window needs the `windowSeconds` option of `api-rate-limit.ts` (default 10 s elsewhere).
- One turn at a time per conversation (lock `test:{conversationId}`, 90 s, busy if taken). `conversationId` is at most 256 characters of `A-Za-z0-9_.:-`.

## Store connection

Optional. It lets Meta AI look up products and opening hours by calling back into ChatbotX. ChatbotX creates a Meta **connector** named `store_catalog` (API key auth, header `Authorization`, prefix `Bearer `) with three tools: `search_products` (`GET /api/external-agent/v1/products?q=&limit=`), `get_product` (`GET .../products/{productId}`) and `get_store_info` (`GET .../store`). The connector's `base_url` is the workspace app URL, which must be https and not a loopback or private address (a literal-IP check only; no DNS lookup).

The token is an `ExternalAgentConnector` row (see "Credential" below). `StoreConnection` is `{ status, connectedAt, tokenPrefix, errorCode }`.

| Status | Row | Meaning |
|---|---|---|
| `notConnected` | none | |
| `connecting` | `pending` | Connect in progress (or abandoned) |
| `connected` | `active` | Verified at Meta |
| `failed` | `failed` | `errorCode`: `invalidAppUrl`, `nameTaken`, `providerRejected`, `providerUnavailable`, `toolSetupFailed`, `smokeTestFailed` |
| `disconnecting` | `revoking` | Disconnect started; cleanup may still be running |

Allowed row transitions are a map (`ALLOWED_EXTERNAL_AGENT_CONNECTOR_TRANSITIONS`); every change is `UPDATE ... WHERE id = ? AND status = ? AND attemptRevision = ?` with a row-count check, so a stale caller loses cleanly (409 `conflict`) and never overwrites a newer attempt.

**connect** (lock `store-connection`, needs at least one visible product):
1. No row: insert `pending`, revision 0, a new token. `active`: verify the connector and its tools at Meta with the same test as an adoption (base URL, key header, every tool's full definition, all tools present); all of it, once the row's smoke test has passed after its activation (`lastVerifiedAt` is not before `connectedAt`; a crash between `active` and the smoke test leaves it unverified, so the connect runs `get_store_info` first, and a failing run moves `active` to `failed`), is just a touch of `lastVerifiedAt`. Anything else restarts as `pending` with revision + 1 and a new token (plan §7.5 b), after the connector our row records (`externalConnectorId`) is deleted at Meta (404 = done): it is our own, and left in place its create would answer 409 and the strict adoption would refuse it (an app URL change, a changed tool). `failed` or stale `pending`: restart the same way. A 409 for a connector the row holds no id for is unknown: adopted only when identical, else `nameTaken`, and its tools are never repaired silently. The checklist offers Disconnect next to Retry on a `failed` row. `revoking`: finish the revoke first.
2. Create the connector. If the name exists (409), adopt it only when `base_url`, auth type, header and tool set all match (each tool's method, path, path and query parameters with their types and `required` flags, user-auth requirement, no extra headers, body or transformation; a tool with a broken definition is refused, never repaired); otherwise `failed` / `nameTaken`. Save its id, create the missing tools, mark the row `active` (the smoke test needs an active token), run `get_store_info` as a smoke test and only then stamp `lastVerifiedAt`; a failed smoke test moves `active` to `failed` and the token dies with it.

**disconnect:** the row goes `revoking` first, so the token stops working immediately (authentication requires `active`; there is no cache). Then the connector is deleted at Meta; success or 404 deletes the row. Any other error keeps `revoking` and enqueues the cleanup job.

**The channel is disconnected:** `integrationWhatsappService.disconnect` deletes the inbox's connector rows in its own transaction (`externalAgentConnectorService.deleteByInbox`), because the Inbox row stays and its token would otherwise keep authenticating. Token authentication also joins the inbox and refuses one whose status is not `connected` (a workspace-level connector has no inbox and is unaffected). Without a channel there is no credential to call Meta with, so the Meta-side connector is left behind: it cannot authenticate, because our row is gone, and a manual clean-up in Meta's Business Suite removes it. `disconnectStore` and the cleanup job work without a target too (the row is removed locally, no Meta call), so a token can always be revoked and the job never retries forever on a missing integration.

## Credential and external-agent routes

`ExternalAgentConnector` is a credential ChatbotX **issues** to an outside AI (not a workspace API token, because those reach orders and contacts). The token is `cbx_agt_` + 43 URL-safe characters, shown to nobody: it is sent to Meta as the connector's API key. Only its SHA-256 hash (`tokenHash`, unique) and a 12-character `tokenPrefix` are stored. The row cascades with its workspace and inbox, and is not copied by templates.

Meta calls these routes (read-only `GET`, outside oRPC, so **not** in the OpenAPI spec, the CLI or MCP):

| Route | Returns |
|---|---|
| `/api/external-agent/v1/products?q=&limit=` | Visible products matching `q` (1-100 characters), `limit` 1-10: `{ products: [{ id, name, price (final, after discount), originalPrice, currency, inStock, imageUrl, url }] }` |
| `/api/external-agent/v1/products/{productId}` | One product with its enabled variants and stock; another workspace's id is 404 |
| `/api/external-agent/v1/store` | `{ name, timezone, openingHours, isOpenNow, address, paymentMethods, delivery }` |

Never orders, contacts, conversations or ids of other resources (scope `catalog` only). Steps for every call: `Authorization: Bearer` shape check, a per-IP rate limit, token lookup **by hash in the database with no cache** (a revoked token fails on the very next call), a per-connector rate limit, the read, `Cache-Control: no-store`. The token is never logged.

| Status | `error.code` | When |
|---|---|---|
| 400 | `INVALID_REQUEST` | Bad `q`, `limit` or product id (validated after authentication) |
| 401 | `UNAUTHORIZED` | Missing, malformed, unknown, revoked or non-active token: one identical answer |
| 403 | `FORBIDDEN` | Scope missing, or the workspace is frozen/blocked/being deleted |
| 404 | `NOT_FOUND` | Product not found or hidden |
| 429 | `RATE_LIMITED` | `Retry-After` set. Per 10 s: 1000 per IP (3000 when the IP is unknown; Meta's egress IPs are shared by all merchants, so this is a flood guard) and 300 per connector |
| 500 | `SYSTEM_ERROR` | Safe to retry |

**Invariant 23 exemption:** these routes are a machine data channel for an outside service using its own credential, not a user operation, so they have no public procedure (listed in `docs/agents/invariants.md`). The connect/disconnect operations that create the credential are public procedures. **Operators:** the token travels in the `Authorization` header; keep headers out of access logs.

## Cleanup job

`externalAgentConnectorCleanup` (default queue) finishes work a request could not: deleting the Meta connector of a `revoking` row, and clearing a `pending` row abandoned for more than 15 minutes (a crash mid-connect). `jobId` `ext-agent-cleanup-{id}-{revision}`, 5 attempts, exponential backoff from 30 s, removed on completion and on failure (so the next lazy check can enqueue again). It re-checks the row with the revision first, so a stale job is a no-op, and runs under `withBlockedOwnerGuard`. A stale `pending` row becomes `failed` / `providerUnavailable` (remote connector deleted) so the next connect rotates it. There is no cron: `getStoreConnection` and an overview load on a cache miss enqueue it when they see an overdue row.

## Out of scope (v1)

Allowlist, files, websites, follow-up, never-say phrases, voice, insights, evaluation, deleting the agent and configuration rollback stay in WhatsApp Manager (the panel links there). Instagram and Messenger use the same Meta API; the design supports them, but adding them is separate work (see "Channels").

## Operations and troubleshooting

- **"Accept Meta's terms"** (`termsRequired` / 409 `metaBusinessAgentTermsRequired`): the business owner must accept Meta's terms once in WhatsApp Manager, then press *Check again*. ChatbotX cannot do it.
- **"Meta AI isn't available for this number"** (`unavailable`): Meta decides eligibility by number and country and gives the reason, shown as is. Nothing to fix in ChatbotX.
- **`noAccess` or 409 `metaBusinessAgentNoAccess`:** the stored token lacks a permission or expired. Reconnect the WhatsApp channel (Embedded Signup or a new token); there is no other token to fall back to.
- **`enable` fails:** `PaymentRequired` (add a payment method in Meta Billing), `RoutingSetupRequired` (choose Meta Business Agent as the main responder for the number in Business Suite), `ReviewRequired` (wait for Meta's review). Fix it in Meta and press *Go live* again. **A missing payment method is not detected today**: Meta documents the cause (audience everyone needs a payment method) but no status or text, and it was never reproduced, so `metaBusinessAgentPaymentRequired` is never raised. What the user sees depends on the status Meta answers the enable call with, per the rules in `integrations/meta-business-agent/src/exception.ts`: 409 shows as `metaBusinessAgentReviewRequired`, 400 as 422 `metaBusinessAgentContentRejected` (with Meta's redacted text, if any), 401/403 as `metaBusinessAgentNoAccess`, 5xx as 502 `metaBusinessAgentUnavailable`. Read Meta's reason in the logs (trace id) and check Meta Billing. A rule should be added once staging records the real response.
- **Test chat times out or answers "busy":** a turn that calls store tools can take over 20 s; one turn runs at a time per chat. 429 means the 60 per hour budget.
- **A cleared field comes back, or the info was reset:** see "Business info". After `metaBusinessAgentBusinessInfoReset`, enter the info again.
- **Store connection stays `failed`:** read `errorCode`. `invalidAppUrl` means the workspace address is not public https (Meta cannot reach it); `nameTaken` means a different `store_catalog` connector exists at Meta; `smokeTestFailed` means Meta could not call back (firewall or tunnel). *Try again* restarts with a new token.
- **A 502 shows as an HTML page behind Cloudflare:** the origin's 502 `metaBusinessAgentUnavailable` can be replaced by Cloudflare's own error page, so a client sees a non-JSON body. Treat any 502 on these procedures as "Meta did not answer; retry".
- **Local development:** Meta must reach `/api/external-agent/v1/*` over public https, so test the store connection through a tunnel (`pnpm --filter builder https` on port 3123 behind it).
- **After deploy:** the take-back job accepts both its old and new payload for one release; nothing to migrate besides the database migration for `ExternalAgentConnector` and `ContactInbox.threadPreviousOwnerRole`.

## UI copy

Source: the mockups in `docs/meta-business-agent/mockups/`. The English copy below is `metaBusinessAgent.*` in `apps/builder/messages/en.json` (all 21 locales carry the same keys). Brand-neutral on purpose (white-label): the store is "your store", never a product name.

| Key | English |
| --- | --- |
| `metaBusinessAgent.title` | Meta AI agent |
| `metaBusinessAgent.adminOnly` | Only workspace super admins can change this. |
| `metaBusinessAgent.done` | Done |
| `metaBusinessAgent.checkAgain` | Check again |
| `metaBusinessAgent.note` | When live, Meta AI answers new conversations first. Your team can take over any conversation in Inbox. Files, websites and advanced options stay in <manager>WhatsApp Manager</manager>. |
| `metaBusinessAgent.status.live` | Live |
| `metaBusinessAgent.status.off` | Off |
| `metaBusinessAgent.status.testNumbers` | Test numbers only |
| `metaBusinessAgent.status.liveDescription` | Answering customers on this number. Your team can take over any conversation in Inbox. |
| `metaBusinessAgent.status.offDescription` | Set up and tested, but not answering customers yet. Go live when you are happy with the answers. |
| `metaBusinessAgent.status.testNumbersDescription` | Answering test numbers only. Go live to answer all customers. |
| `metaBusinessAgent.status.progress` | {done} of 4 done |
| `metaBusinessAgent.status.goLive` | Go live |
| `metaBusinessAgent.status.turnOff` | Turn off |
| `metaBusinessAgent.states.notSetUp.title` | Let Meta AI answer your customers |
| `metaBusinessAgent.states.notSetUp.description` | Meta's AI replies on this WhatsApp number using your business info, FAQs and instructions. You can try it here before any customer sees it. Your team can still take over in Inbox. |
| `metaBusinessAgent.states.notSetUp.action` | Set up |
| `metaBusinessAgent.states.preparing.title` | Meta is preparing your agent… |
| `metaBusinessAgent.states.preparing.description` | This usually takes under a minute. |
| `metaBusinessAgent.states.termsRequired.title` | Accept Meta's terms for Meta AI |
| `metaBusinessAgent.states.termsRequired.description` | Meta requires the business owner to accept its terms once in WhatsApp Manager → Account tools → Meta Business Agent. Come back here when done. |
| `metaBusinessAgent.states.termsRequired.open` | Open WhatsApp Manager |
| `metaBusinessAgent.states.unavailable.title` | Meta AI isn't available for this number |
| `metaBusinessAgent.states.unavailable.reason` | Meta says: “{reason}” |
| `metaBusinessAgent.states.unavailable.noReason` | Meta doesn't offer Meta AI for this number yet. |
| `metaBusinessAgent.states.noAccess.title` | Can't reach Meta AI for this number |
| `metaBusinessAgent.states.noAccess.description` | The WhatsApp connection is missing a permission. Reconnect the number to fix it. |
| `metaBusinessAgent.states.noAccess.action` | Reconnect WhatsApp |
| `metaBusinessAgent.states.notSupported.title` | Meta AI isn't available on this channel |
| `metaBusinessAgent.states.notSupported.description` | Meta AI agents are only supported on WhatsApp numbers for now. |
| `metaBusinessAgent.states.loadFailed.title` | Couldn't load the Meta AI agent |
| `metaBusinessAgent.states.loadFailed.description` | Meta didn't answer. Try again in a moment. |
| `metaBusinessAgent.checklist.title` | What the agent knows |
| `metaBusinessAgent.checklist.description` | Meta's AI answers only from what you add here. |
| `metaBusinessAgent.checklist.businessInfo.title` | Business info |
| `metaBusinessAgent.checklist.businessInfo.empty` | Tell the agent what your business is and does |
| `metaBusinessAgent.checklist.businessInfo.summary` | {count, plural, one {# field filled in} other {# fields filled in}} |
| `metaBusinessAgent.checklist.faqs.title` | FAQs |
| `metaBusinessAgent.checklist.faqs.empty` | Add the questions customers ask most |
| `metaBusinessAgent.checklist.faqs.summary` | {count, plural, one {# question} other {# questions}} |
| `metaBusinessAgent.checklist.instructions.title` | Instructions |
| `metaBusinessAgent.checklist.instructions.empty` | Tell the agent how to behave in a situation |
| `metaBusinessAgent.checklist.instructions.total` | {count, plural, one {# instruction} other {# instructions}} |
| `metaBusinessAgent.checklist.instructions.active` | {count} active |
| `metaBusinessAgent.checklist.instructions.inReview` | {count} in review |
| `metaBusinessAgent.checklist.instructions.blocked` | {count} blocked |
| `metaBusinessAgent.checklist.storeConnection.title` | Store connection |
| `metaBusinessAgent.checklist.storeConnection.notConnected` | Optional · let the agent look up your products and opening hours |
| `metaBusinessAgent.checklist.storeConnection.connecting` | Connecting… |
| `metaBusinessAgent.checklist.storeConnection.connected` | Connected · products and opening hours |
| `metaBusinessAgent.checklist.storeConnection.failed` | The last connection attempt failed |
| `metaBusinessAgent.checklist.storeConnection.disconnecting` | Disconnecting… |
| `metaBusinessAgent.testChat.title` | Try your agent |
| `metaBusinessAgent.testChat.description` | Free. Never sent to customers. |
| `metaBusinessAgent.testChat.newChat` | New chat |
| `metaBusinessAgent.testChat.inputLabel` | Message as a customer |
| `metaBusinessAgent.testChat.placeholder` | Ask like a customer would… |
| `metaBusinessAgent.testChat.starterHours` | What are your opening hours? |
| `metaBusinessAgent.testChat.starterReturns` | Can I return a product? |
| `metaBusinessAgent.testChat.handoverMissing` | For the last question the agent would hand over to your team: it's missing information. |
| `metaBusinessAgent.testChat.handoverOther` | For the last question the agent would hand over to your team. |
| `metaBusinessAgent.testChat.addBusinessInfo` | Add it to Business info |
| `metaBusinessAgent.testChat.noReply` | The agent chose not to answer: {reason} |
| `metaBusinessAgent.businessInfo.title` | Business info |
| `metaBusinessAgent.businessInfo.description` | Write it the way you'd brief a new employee. Leave a field empty if it doesn't apply. |
| `metaBusinessAgent.businessInfo.fields.description` | About your business |
| `metaBusinessAgent.businessInfo.fields.openingHours` | Opening hours |
| `metaBusinessAgent.businessInfo.fields.email` | Contact email |
| `metaBusinessAgent.businessInfo.fields.address` | Address |
| `metaBusinessAgent.businessInfo.fields.paymentMethods` | Payment methods |
| `metaBusinessAgent.businessInfo.fields.deliveryAndShipping` | Delivery and shipping |
| `metaBusinessAgent.businessInfo.fields.returnPolicy` | Returns and refunds |
| `metaBusinessAgent.businessInfo.fields.howToOrder` | How to order |
| `metaBusinessAgent.faqs.title` | FAQs |
| `metaBusinessAgent.faqs.description` | Questions customers ask often, with the answer you want given. |
| `metaBusinessAgent.faqs.add` | Add question |
| `metaBusinessAgent.faqs.question` | Question |
| `metaBusinessAgent.faqs.answer` | Answer |
| `metaBusinessAgent.faqs.empty` | No questions yet. |
| `metaBusinessAgent.faqs.savedNote` | Saved to Meta right away · {count, plural, one {# question} other {# questions}} |
| `metaBusinessAgent.faqs.contentRejected` | Meta didn't accept this answer. Remove personal details such as private phone numbers, then save again. |
| `metaBusinessAgent.faqs.editQuestion` | Edit question |
| `metaBusinessAgent.faqs.deleteQuestion` | Delete question |
| `metaBusinessAgent.instructions.title` | Instructions |
| `metaBusinessAgent.instructions.description` | Tell the agent how to behave in a situation. Meta reviews each one before using it. |
| `metaBusinessAgent.instructions.add` | Add instruction |
| `metaBusinessAgent.instructions.name` | Name |
| `metaBusinessAgent.instructions.whenToUse` | When should it apply? |
| `metaBusinessAgent.instructions.body` | What should the agent do? |
| `metaBusinessAgent.instructions.personalDataHint` | Avoid personal data (phone numbers, IDs). Meta blocks instructions that contain it. |
| `metaBusinessAgent.instructions.empty` | No instructions yet. |
| `metaBusinessAgent.instructions.when` | When: {text} |
| `metaBusinessAgent.instructions.status.active` | Active |
| `metaBusinessAgent.instructions.status.inReview` | In review |
| `metaBusinessAgent.instructions.status.blocked` | Blocked |
| `metaBusinessAgent.storeConnection.title` | Connect your store |
| `metaBusinessAgent.storeConnection.description` | Meta AI can then answer “do you have…?”, “how much is…?” and “are you open now?” with live data. |
| `metaBusinessAgent.storeConnection.canRead` | Meta AI can read |
| `metaBusinessAgent.storeConnection.readProducts` | Products on sale: name, price, stock, photo, shop link |
| `metaBusinessAgent.storeConnection.readStore` | Store hours, address, payment and delivery options |
| `metaBusinessAgent.storeConnection.cannotSee` | Meta AI can't see |
| `metaBusinessAgent.storeConnection.cannotSeeItems` | Orders, contacts, conversations or anything else in your workspace |
| `metaBusinessAgent.storeConnection.disconnectNote` | You can disconnect at any time. Access stops immediately. |
| `metaBusinessAgent.storeConnection.confirm` | Connect store |
| `metaBusinessAgent.storeConnection.tryAgain` | Try again |
| `metaBusinessAgent.storeConnection.failed` | Meta couldn't finish the connection. Nothing was shared. |
| `metaBusinessAgent.storeConnection.disconnectTitle` | Disconnect your store? |
| `metaBusinessAgent.storeConnection.disconnectDescription` | Meta AI can no longer look up your products or opening hours. Access stops immediately. |
| `metaBusinessAgent.storeConnection.errors.invalidAppUrl` | Your workspace address isn't reachable from the internet, so Meta can't connect to it. |
| `metaBusinessAgent.storeConnection.errors.nameTaken` | Another connection with the same name already exists in Meta for this number. |
| `metaBusinessAgent.storeConnection.errors.providerRejected` | Meta didn't accept the connection. Nothing was shared. |
| `metaBusinessAgent.storeConnection.errors.providerUnavailable` | Meta didn't answer. Nothing was shared. Try again in a moment. |
| `metaBusinessAgent.storeConnection.errors.toolSetupFailed` | Meta couldn't set up the store lookups. Nothing was shared. |
| `metaBusinessAgent.storeConnection.errors.smokeTestFailed` | The connection was created but the test lookup failed. Nothing was shared. |
| `metaBusinessAgent.enable.title` | Let Meta AI answer customers? |
| `metaBusinessAgent.enable.description` | Meta AI will answer new conversations on this number. Conversations your team is in right now stay with you. |
| `metaBusinessAgent.enable.descriptionForNumber` | Meta AI will answer <strong>new</strong> conversations on <phone>{phoneNumber}</phone>. Conversations your team is in right now stay with you. |
| `metaBusinessAgent.enable.takeOver` | Your team can take over any conversation in Inbox. |
| `metaBusinessAgent.enable.visible` | You'll see Meta AI's conversations in Inbox. |
| `metaBusinessAgent.enable.notVisible` | You won't see Meta AI's conversations in Inbox until a person is needed. |
| `metaBusinessAgent.enable.turnOnVisibility` | Turn on visibility in Business Suite |
| `metaBusinessAgent.enable.routingPath` | Business Suite → Settings → WhatsApp accounts → your account → Conversation routing |
| `metaBusinessAgent.enable.pauses` | Flows, keywords and the AI agent pause in conversations Meta AI is handling. Broadcasts still send. |
| `metaBusinessAgent.enable.billing` | Meta bills the business for AI conversations. |
| `metaBusinessAgent.enable.payment` | Meta needs a payment method before AI can answer everyone. |
| `metaBusinessAgent.enable.addBilling` | Add in Meta Billing |
| `metaBusinessAgent.enable.routing` | Choose Meta Business Agent as the main responder for this number. |
| `metaBusinessAgent.enable.review` | Meta is still reviewing this agent. Try again once the review is done. |
| `metaBusinessAgent.enable.openBusinessSuite` | Open Business Suite |
| `metaBusinessAgent.enable.afterFixing` | After fixing it in Meta, press Go live again. |
| `metaBusinessAgent.disable.title` | Turn off Meta AI? |
| `metaBusinessAgent.disable.description` | Meta AI stops replying right away. Conversations it was handling come back to your bot when the customer next writes. If you turn it on again later, it only answers new conversations. |
| `metaBusinessAgent.disable.newCustomers` | New customers go back to your bot automatically. Flows, keywords and your AI agent start again. |
| `metaBusinessAgent.disable.confirm` | Turn off |
| `metaBusinessAgent.errors.termsRequired` | Accept Meta's terms for Meta AI in WhatsApp Manager first. |
| `metaBusinessAgent.errors.noAccess` | Meta refused the connection to this number. Reconnect WhatsApp and try again. |
| `metaBusinessAgent.errors.notSetUp` | Set up the Meta AI agent for this number first. |
| `metaBusinessAgent.errors.rateLimited` | Too many requests. Wait a moment and try again. |
| `metaBusinessAgent.errors.unavailable` | Meta didn't answer. Try again in a moment. |
| `metaBusinessAgent.errors.busy` | Another change is in progress. Try again in a moment. |
| `metaBusinessAgent.errors.contentRejected` | Meta didn't accept this content. Remove personal details such as private phone numbers, then save again. |
| `metaBusinessAgent.errors.outcomeUnknown` | Meta may have saved this change but it couldn't be confirmed. Reload and check before trying again. |
| `metaBusinessAgent.errors.businessInfoReset` | Meta cleared your business info while removing a field and couldn't save the rest back. Enter it again. |
| `metaBusinessAgent.errors.conflict` | Meta changed this at the same time. Try again. |
| `metaBusinessAgent.errors.paymentRequired` | Meta needs a payment method before AI can answer everyone. |
| `metaBusinessAgent.errors.routingSetupRequired` | Choose Meta Business Agent as the main responder for this number in Meta. |
| `metaBusinessAgent.errors.reviewRequired` | Meta is still reviewing this agent. Try again once the review is done. |
| `metaBusinessAgent.errors.storeEmpty` | Add at least one product to your store first. |
| `whatsapp.tabs.metaBusinessAgent` | AI Agent (Meta) |
