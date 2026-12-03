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
| `storeConnection` | status is `connected` (optional for the agent to work; the panel's "Basics done: x of 3" leaves it out) |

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
| `enable` | `PUT /enabled` | Turns the agent on. Optional body `{audience}`: it is set and confirmed first (in the write's own answer, or one read when the answer does not show it; an unconfirmed audience never turns the agent on); **omitted keeps the audience the number has now** | confirm_diff |
| `disable` | `DELETE /enabled` (200, returns the overview) | | confirm_destructive (inferred) |

Every write also takes the usual idempotency header. Path ids for FAQs and instructions are limited to `A-Za-z0-9_-` (up to 128 characters) and are checked before any Meta call.

### Optional setup API

Same base, scope and permissions (private reads: any member; private writes: super admin). Lists are wrapped (`{websites}`, `{files}`, `{connectors}`, `{tools}`). Deletes are 204 and stay allowed on a trial-expired workspace. HITL: deletes are `confirm_destructive` (inferred); outbound where a secret, URL or file leaves the platform; the rest `confirm_diff`.

| Procedure | Method and path | Notes | HITL |
|---|---|---|---|
| `getSetupSummary` | `GET /setup-summary` | Counts per optional part, each `{state: ready\|unavailable}`; includes `noReplySeen` | none |
| `getAudience` / `updateAudience` | `GET` / `PUT /audience` | `everyone` or `testNumbersOnly`; the update returns the overview. An unknown outcome is settled by reading back | confirm_diff |
| `addTestNumber` | `POST /test-numbers` (201) | Exactly one of `phoneNumber` or `bsuid`. A repeat returns `alreadyPresent: true` (the status stays 201: the repo has no per-response status precedent, and varying it would change the response shape for the RPC client, CLI and MCP) | confirm_diff |
| `removeTestNumber` | `DELETE /test-numbers/{testNumberId}` | | confirm_destructive |
| `listNoReplyChats` | `GET /no-reply-chats` | Keyset paged; `outcome`, `cursor`, `limit` 1 to 100 | none |
| `getBehaviour` / `updateBehaviour` | `GET` / `PATCH /behaviour` | Handoff (`releaseAfterHandoff`, `handoffMessage`), follow-up (`{state: off}` or `{state: on, delay}`), never-say phrases. Meta omits the whole `handoff` and `followup` objects once they are off and keeps no message for them: an omitted `handoff` reads as release off with the default message, and a write counts as applied when what Meta reports, read the same way, matches the changed parts (a disabled handoff is confirmed by an omitted one, its message is not compared). A handoff message cannot be changed while release stays off (validation error): turn release on in the same call | confirm_diff |
| `listWebsites`, `addWebsite`, `updateWebsite`, `removeWebsite` | `/websites[/{websiteId}]` | `crawl: wholeSite \| onlyTheseUrls`; the include/exclude filters are kept with either (Meta stores both); public https only; `PUT` sends every field; addresses are matched in URL form (Meta stores `https://example.com` as `https://example.com/`) | add and update: confirm_outbound |
| `listFiles`, `createFileUpload`, `completeFileUpload` (202), `getFileUpload`, `checkFileUpload`, `dismissFileUpload` (204), `removeFile` | `/files...` | Presigned PUT, then complete; the worker sends the file. `dismissFileUpload` clears an upload that `failed` with no Meta file (never calls Meta; the retention sweep deletes the stored object), anything else is refused | complete: confirm_outbound |
| `listConnectors`, `getConnector`, `createConnector`, `updateConnector`, `removeConnector` | `/connectors[/{connectorId}]` | Secrets write-only; the store connection is managed (`metaBusinessAgentConnectorManaged`) | create and update: confirm_outbound |
| `setConnectorCredentials`, `setConnectorCertificate` | `PUT /connectors/{id}/credentials`, `/certificate` | Credentials replace the whole set | confirm_outbound |
| `refreshConnectorTools` | `POST /connectors/{id}/tool-refresh` | MCP only; 200 with `sync: error` keeps the old tools | confirm_diff |
| `listTools`, `getTool`, `createTool`, `updateTool`, `removeTool` | `/connectors/{id}/tools[/{toolId}]` | MCP and store tools are read-only. Tool definitions are admin-only (private: super admin; public: full-access token, even for `listTools` and `getTool`) because fixed values can be secrets; values are not masked, so `updateTool` can read and merge. Create and update are outbound | create and update: confirm_outbound |
| `getBudget` / `updateBudget` | `GET` / `PUT /budget` | Portfolio limits; `expectedVersion` or `metaBusinessAgentBudgetChanged` | confirm_diff |
| `getConnectorLogs` | `GET /connectors/{id}/logs` | Diagnostic | none |
| `runToolTest` | `POST /connectors/{id}/tools/{toolId}/test-runs` | Diagnostic; calls the real service once, never retried; 20 per minute per inbox (`meta-business-agent-tool-run`). Refused for an MCP tool (`metaBusinessAgentConnectorManaged`, before the budget is spent): Meta returns no parameters for it (`path: ""`), so its input is unknown | confirm_outbound |
| `listTestSteps` | `GET /test-messages/{conversationId}/steps` | Diagnostic; 404 for a conversation id this platform did not issue | none |

**Diagnostic data policy.** Steps, connector logs, tool definitions and tool test runs can hold customer data or tokens. Privately they are super admin only (reads too). Publicly they need a `full`-access token: a `read_only` token is refused even on a GET (`requireFullAccessToken`). They are never cached, never stored for an idempotency replay (the `runToolTest` route is in `IDEMPOTENCY_EXEMPT_PATHS`) and never logged; each text field is cut at 64 KB with `truncated: true`.

New error codes: `metaBusinessAgentTestNumbersFull` (409), `ConnectorManaged` (409), `NameTaken` (409), `FileTooLarge` (413), `FileTypeUnsupported` (422), `UploadNotFound` (404), `TooManyUploads` (429), `FileChanged` (409), `BudgetChanged` (409), `BudgetInvalid` (422), `UnexpectedResponse` (502), all prefixed `metaBusinessAgent`.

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

## Knowledge-file upload worker

Knowledge files are one purpose (`metaBusinessAgentKnowledge`) of the generic **temporary file** pipeline: a `TemporaryFile` row stages a user's file in private storage, and a worker delivers it to a destination. Nothing in the pipeline's table, service (`packages/business/src/temporary-file/`), queue or worker (`apps/worker/src/temporary-file/`) names Meta; this section covers what Meta's destination adds. The public procedures (`createFileUpload`, `completeFileUpload`, `getFileUpload`, `checkFileUpload`, `dismissFileUpload`, `listFiles`, `removeFile`) keep their routes, inputs, outputs and error codes: the stored states map onto the same public ones (`succeeded` reads as `completed`, `expired` as `failed` with code `expired`).

Files reach Meta from the `temporaryFileDelivery` queue (consumed inside the `low` worker process), never on the live-messaging `integration` queue. `TEMPORARY_FILE_DELIVERY_CONCURRENCY` (default 2) bounds deliveries per process; `TEMPORARY_FILE_DELIVERY_MAX_PER_MINUTE` (default 30) is a BullMQ limiter kept in Redis, so it holds across every worker process.

- **The row:** scope (`workspaceId`, `inboxId`, `createdByUserId`; the inbox and the uploader are set to null when they are deleted, so the row outlives them for storage cleanup), `purpose`, a status with a `revision` fence (every change is a compare-and-set on `(id, status, revision)`), the storage columns (`storagePath` built by the server from ids as `temporary-files/{workspaceId}/{purpose}/{inboxId or workspace}/{fileId}`, never from the file name; `storageETag`, `verifiedAt`, `presignExpiresAt`, `storageFinalizeAfter`), and the destination columns (`destinationScopeKey`, `destinationName`, `externalId`; for Meta the number's id, the `<stem>-<12 hex>.<ext>` name Meta lists, and Meta's file id). `metadata` holds only what one destination needs, versioned and parsed by that destination (Meta's is `knowledge-file-metadata.ts`); for Meta it records that the owner dismissed a failed upload.
- **Deadlines, not scans:** each sweep reads one deadline column in order, set from the purpose's policy when the row is written: `nextActionAt` (the upload's expiry, a lost job's recovery, an expired lease), `storageCleanupAt` (the next storage delete) and `deleteAfterAt` (when the row may go; null keeps it, for a file still at Meta or an unknown outcome). Meta's policy: an upload that is not completed expires 65 minutes after creation, a lease lasts 15 minutes, a `queued` row waits 10 minutes before recovery looks at it, storage deletes are final 10 minutes after the presigned PUT expired, a failed or expired row is kept 30 days and a row whose Meta file was removed goes at once.
- **One job per row and generation:** `jobId` `temporary-file-{uploadId}-{enqueueGeneration}`, 3 attempts in total (30 s exponential backoff), the failed job kept 7 days. A retry keeps the job; only the recovery sweep bumps the generation, and only when the job is missing (the enqueue itself failed). A failed job is never re-queued: a new try is a new upload. The builder enqueues it through `enqueueTemporaryFileDelivery` (`@chatbotx.io/worker-config`).
- **What the job does:** looks the destination up by the row's `purpose`, claims `queued` to `processing` (the policy's lease), reads the object `IfMatch` its stored ETag, counts the bytes as they stream (over or short is `failed` / `sizeMismatch`) and hands the stream to the destination's `deliver` (for Meta a multipart post with a 10 minute timeout). The file is never held in memory.
- **By outcome:** the destination classifies a failed delivery (`classifyFailure`). Success is `succeeded`. A request that never left, a 429 or a plain refusal did not apply (`notApplied`): the row returns to `queued` and BullMQ retries (the last attempt is `failed` / `retriesExhausted`). A timeout, a dropped connection, a 5xx or a 409 may have applied (`maybeApplied`): the destination is asked what it holds under the row's name (Meta's files are listed), one match is `succeeded`, none is `outcomeUnknown`, and the file is never sent again. A 400 is `failed` / `contentRejected` (`rejected`); a refusal of the call is a final `failed` with the code the destination names (`refused`). A changed object is `fileChanged`, a missing one `objectMissing`, a gone inbox `targetUnavailable`.
- **Recovery sweep (every 5 minutes, schedule queue):** reads rows whose `nextActionAt` is due at one cutoff per run, oldest first, and first moves each row's `nextActionAt` one recovery delay on (without changing its revision), so a row it leaves alone cannot head every run. `awaitingUpload` becomes `expired`; a `queued` row is checked against its job (missing is queued again under the next generation, failed is `retriesExhausted`, waiting, running, backing off or finished is left alone); an expired lease is reconciled, never re-sent. A row of an inbox-scoped purpose whose inbox is gone (or whose target is unavailable) cannot be asked: `awaitingUpload` and `queued` fail as `targetUnavailable`, but a `processing` row may already be at Meta, so it becomes `outcomeUnknown`; storage is cleaned either way. A finished job that left the row `queued` was a blocked owner's no-op: it is queued again once the job's id is gone (a day).
- **Retention sweep (daily):** deletes the stored object of ended files once `storageFinalizeAfter` has passed (an earlier delete schedules the next one for that moment, so the second delete catches an object a late PUT recreated; a failed delete is retried an hour later), then deletes rows whose `deleteAfterAt` has passed and whose storage is clean. Before that it gives the finished (`succeeded`, `outcomeUnknown`) rows of a deleted inbox, which have no deadline, a `deleteAfterAt` from the policy, so they go too. Both sweeps read pages of 500 in `(deadline, id)` order (at most 20 per run; each page continues after the last row's cursor, each is served by one partial index), skip a row that fails and take a lock so only one run goes at a time.
- **Workspace purge:** once the purge has deleted the files' objects and rows, it queues a delayed (+15 minutes, after the last signature expired) sweep that lists `temporary-files/{workspaceId}/` and deletes what a late PUT left.

### Adding a destination

A new feature that stages a file adds a destination, not a table or a queue:

1. Add its value to `temporaryFilePurposes` (`packages/database/src/partials/temporary-file.ts`) and, if it needs adapter-only data, a versioned zod schema for the `metadata` column next to its destination. A new purpose value is a new pg enum value, so it needs a migration.
2. Implement `TemporaryFileIntake` (`ownerScope`: `inbox` for files that belong to an inbox and go with it, `workspace` for files that do not; validate the declared file and name it with `buildDestinationName`, the admission limits, the policy, the target lookups, `findDeliveredIds`, `afterDelivered`) next to the feature, with no vendor runtime in it, so the builder can use it. Add `TemporaryFileDelivery` (`deliver`, `classifyFailure`, `refusalErrorCode`) where the transport lives; Meta's lives in `packages/business/src/meta-business-agent/knowledge-file-destination.ts`, with its Node-only upload passed in by the worker.
3. Register the destination in `apps/worker/src/temporary-file/destinations.ts`; the map is exhaustive over the purposes, so a missing entry does not compile.
4. Call `createTemporaryFile` / `completeTemporaryFile` / `checkTemporaryFile` from the feature's own service. The storage key, the presigned URL, the admission count, the compare-and-set transitions, the sweeps and the workspace purge need no change.

## Deploy notes

- **Storage lifecycle rule (required):** nothing in this repository manages the bucket's lifecycle configuration. Add a rule on the `temporary-files/` prefix that expires objects after 2 days. Deleting an inbox or channel only unsets `inboxId` on its file rows, so the recovery sweep fails them as `targetUnavailable` and the retention sweep still cleans their storage; this rule is the backstop behind that, the late-PUT guard and the workspace purge sweep.
- **Bucket CORS:** the browser uploads knowledge files straight to the bucket with a presigned PUT, so the bucket's CORS must allow `PUT` (and the `Content-Type` header) from the builder origin.
- **Deploy order:** the `default`, `schedule`, `low` and `integration` workers before the builder. The builder enqueues `metaClearInferredOwnerLabels` on `default` and `temporaryFileDelivery` on `low`; the `schedule` worker registers the reply-watch sweeps; the `integration` worker enqueues the `metaReplyWatch` and `metaReplyWatchReplay` jobs itself (from standby deliveries), not the builder, and runs them. Each must run the new code before anything enqueues its jobs.
- **Idempotent connector create:** a retry compares name, description, base URL, protocol, sign-in type and the user-auth injection with the existing connector. It cannot detect a `requiresCertificate` change on an existing connector that holds no certificate, because Meta does not return `requires_certificate`.
- **Migrations:** two. The second holds two partial indexes on `ContactInbox` (the per-inbox watch reads, and `(aiReplyWatchOutcome, aiReplyWatchSince, id)` for the two sweeps across every inbox), each `CREATE INDEX CONCURRENTLY`, so it must not share a transaction with other statements (the runner runs such a migration statement by statement, outside a transaction). The first migration also creates the `TemporaryFile` table with one partial index per sweep deadline (`nextActionAt`, `storageCleanupAt`, `deleteAfterAt`). Both migrations are unreleased and were edited in place: a database that already applied an earlier version of them keeps the old table shape and must have it dropped and the migration re-applied by hand.
- **Environment:** `TEMPORARY_FILE_DELIVERY_CONCURRENCY` and `TEMPORARY_FILE_DELIVERY_MAX_PER_MINUTE` (both documented in `.env.example`, defaults above).

## Setup panel (UI)

The WhatsApp tab renders one panel (`components/meta-business-agent-panel.tsx`). Every control calls the same public procedures as the API, so nothing here is UI-only.

- **Status card:** Off, On for test numbers only, or On for everyone, with *Basics done: x of 3* (business info, FAQs, active instructions). Instructions that are only *in review* at Meta do not count, but they get their own card state ("Meta is reviewing your instructions", primary action: the test chat) and an "In review" pill on the row; blocked ones get a "Blocked" pill, a plain reason and an Edit button. The store connection and every optional part are never counted. *Go live* opens the go-live steps; *Turn off* opens a confirm dialog.
- **Four sections**, each a collapsible group of rows with a status pill and a *Change* button that opens a dialog: (1) *What the AI knows* (business info, FAQs, instructions, files, websites), (2) *What the AI can do* (store connection, connections, tools), (3) *Who the AI answers* (audience: test numbers or everyone), (4) behaviour and usage limits. Optional rows carry an *Optional* badge. A row whose summary could not be read shows "Couldn't check this right now" rather than a wrong state.
- **Go live safely:** a stepper (test chat, add test numbers, check routing, turn on for test numbers, message from a test phone, answer everyone, confirm a real reply). Turning on is a live change even for test numbers, because ChatbotX stops being the first to answer on the number. "Answer everyone" has one rule (`isEveryoneUnlocked` in `lib/go-live.ts`: the agent is on and the routing was checked after turning on) used by the go-live step and by the audience dialog, which disables "Everyone" with a "Check routing" button while the agent is on and the check has not passed. A failed routing check says why it may fail and links to the routing settings.
- **Where the owner can get stuck:** every waiting or failing state says that it is stuck, why, and the one next action. Setup still preparing after 90 s shows "Still preparing at Meta" with *Check again*; a store connection still changing after 90 s shows *Check again*, and a failed one shows its stored reason in plain words (`storeConnection.errors.*`); the usage limits show a load error with *Check again* and a copy variant for a portfolio without a name, and say that when a limit is reached the AI silently stops replying (Meta gives no signal, so no "reached" state is invented); an unavailable agent leads with plain words and keeps Meta's text under "Technical details" (as does a website that could not be read); a website Meta has kept `in_progress` for over an hour (counted from the newer of `created_at` and `last_crawled_at`; `pending` never counts, because an edit resets the status but not `created_at`) is `stillReading` and says to check that the site is public: Meta can stay `in_progress` for hours with no pages read and documents no limit; "reply monitoring unavailable" links to the routing settings; the test chat hints at adding an FAQ when the agent had no answer; whether the test chat was tried is remembered per inbox in this browser (`localStorage`, key `mba-tried-test-chat:{inboxId}`). A failed upload that never reached Meta is dismissed with `dismissFileUpload`.
- **No reply seen row** (from `getSetupSummary.noReplySeen`): chats the bot took over in the last 7 days, chats flagged for a person, customers still waiting (under 5 minutes), or all clear. Source and rules: `docs/whatsapp-conversation-routing.md`.
- **Test chat:** unchanged; it shows tool calls and UI components the agent would send.

**Templates: not applicable (decision).** The agent's configuration lives at Meta, keyed by the WhatsApp number, not in a ChatbotX table users build. There is no template-copied table, `TOOL_TEMPLATE_COVERAGE` entry or id reference to remap, so Templates never copy or reference it.

## Out of scope (v1)

Voice, interactive-message configuration, insights dashboards, evaluation (Eval), deleting the agent and configuration rollback stay in WhatsApp Manager (the panel links there). Instagram and Messenger use the same Meta API; the design supports them, but adding them is separate work (see "Channels").

## Operations and troubleshooting

- **"Accept Meta's terms"** (`termsRequired` / 409 `metaBusinessAgentTermsRequired`): the business owner must accept Meta's terms once in WhatsApp Manager, then press *Check again*. ChatbotX cannot do it.
- **"Meta AI isn't available for this number"** (`unavailable`): Meta decides eligibility by number and country and gives the reason, shown as is. Nothing to fix in ChatbotX.
- **`noAccess` or 409 `metaBusinessAgentNoAccess`:** the stored token lacks a permission or expired. Reconnect the WhatsApp channel (Embedded Signup or a new token); there is no other token to fall back to.
- **`enable` fails:** `PaymentRequired` (add a payment method in Meta Billing), `RoutingSetupRequired` (choose Meta Business Agent as the main responder for the number in Business Suite), `ReviewRequired` (wait for Meta's review). Fix it in Meta and press the same button again (the hint names the real button). **A missing payment method is not detected from Meta's answer**: Meta documents the cause (audience everyone needs a payment method) but no status or text. So for the two changes that can widen the audience to everyone (`enable` with no audience or `everyone`, and `updateAudience` to `everyone`) a Meta 400 (`invalidRequest` / `contentRejected`) is mapped to 409 `metaBusinessAgentPaymentRequired` by `rejectionAsPaymentRequired` (`packages/business/src/meta-business-agent/errors.ts`); the UI says Meta refused to turn the AI on for everyone and links to Meta billing (Billing & payments → Accounts → Meta Business Agent accounts). Enabling for test numbers only, disabling and every knowledge write keep the content-rejected copy. Other statuses follow `integrations/meta-business-agent/src/exception.ts`: 409 shows as `metaBusinessAgentReviewRequired`, 401/403 as `metaBusinessAgentNoAccess`, 5xx as 502 `metaBusinessAgentUnavailable`. Read Meta's reason in the logs (trace id) and check Meta Billing.
- **Test chat times out or answers "busy":** a turn that calls store tools can take over 20 s; one turn runs at a time per chat. 429 means the 60 per hour budget.
- **A cleared field comes back, or the info was reset:** see "Business info". After `metaBusinessAgentBusinessInfoReset`, enter the info again.
- **Store connection stays `failed`:** read `errorCode`. `invalidAppUrl` means the workspace address is not public https (Meta cannot reach it); `nameTaken` means a different `store_catalog` connector exists at Meta; `smokeTestFailed` means Meta could not call back (firewall or tunnel). *Try again* restarts with a new token.
- **A 502 shows as an HTML page behind Cloudflare:** the origin's 502 `metaBusinessAgentUnavailable` can be replaced by Cloudflare's own error page, so a client sees a non-JSON body. Treat any 502 on these procedures as "Meta did not answer; retry".
- **Local development:** Meta must reach `/api/external-agent/v1/*` over public https, so test the store connection through a tunnel (`pnpm --filter builder https` on port 3123 behind it).
- **Test-only mode leaves excluded customers silent (live finding):** with the audience set to test numbers only, Meta routes the thread to the agent but the agent does not reply to customers outside the list. The 5-minute take-back (which needs escalation) is the only recovery, so the status and audience copy says those customers get no AI reply and never promises that the team or bot answers them.
- **Reply watch timing and ordering:** the take-back and replay happen about 5 minutes after the customer's first unanswered message, never sooner. A reply clears a `pending` or `flagged` watch only when the watch started strictly before it (`aiReplyWatchSince < reply time`, in the repository's single `recordReply` statement), and WhatsApp provider timestamps have 1-second resolution, so a reply stamped in the same second as the customer's message (or earlier) does not clear the watch. The same strict comparison is what stops a duplicate or older delivery from arming a watch again. The cost is that a chat answered within that second can still be taken back and replayed at 5 minutes; the opposite (`<=`) would let an echo stamped at the message's own time wipe a watch it did not answer. A later-delivered message older than the watch's start is replayed only when it is after the reply watermark the watch armed over (`previousReplyAt`, stored in its own Redis key `mba-reply-watch-previous-reply:{contactInboxId}:{generation}` for an hour when the watch job is queued, never read back from the job: BullMQ trims the whole completed set of the shared integration queue by the finishing job's `count`, so a finished watch job can be gone within seconds); if the key expired or the job was re-queued by the sweep, it is dropped. For the same reason a finished watch job may be missing when the recovery sweep looks, which is safe: a job of a settled or cleared watch ends as stale without a take. If the watch job already replayed the arming message, that earlier message is replayed after it (answered, out of order). **Remaining race:** the job re-reads the watch (still `pending`, same generation) as its last step before dispatching the take, but a reply that lands during the take's own HTTP call can still be taken over, because a reply does not change the thread version and Meta has no conditional take. The watch is then cleared by that reply, so `settleWatchAutoTaken` loses and nothing is replayed (the customer was already answered; the thread is just ours).
- **Reply watch and a stale routing snapshot:** a standby delivery is itself proof that the standby grant is on (Meta delivers standby only to standby-access holders), so the watch arming path treats the delivery being processed as that proof instead of reading `IntegrationWhatsapp.routingRoles`, which stays stale when the agent was enabled outside ChatbotX (for example in WhatsApp Manager). When the stored snapshot disagrees, the deduped routing refresh is queued so the stored snapshot and the panel converge. The panel summary still reads the stored snapshot, and the take-back still needs escalation from a fresh snapshot.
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
| `metaBusinessAgent.status.essentials` | Basics done: {done} of {total} |
| `metaBusinessAgent.optional` | Optional |
| `metaBusinessAgent.setup.knows.title` | 1 · What the AI knows |
| `metaBusinessAgent.setup.canDo.title` | 2 · What the AI can do |
| `metaBusinessAgent.setup.answers.title` | 3 · Who the AI answers |
| `metaBusinessAgent.setup.noReply.title` | No reply seen |
| `metaBusinessAgent.setup.noReply.idle` | Checked only while the AI answers test numbers only |
| `metaBusinessAgent.goLive.title` | Go live safely |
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
| `metaBusinessAgent.states.unavailable.noReason` | Meta doesn't offer Meta AI for this number right now. Nothing is wrong with your setup. Check again later. |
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
| `metaBusinessAgent.testChat.newChat` | New chat (asks "Start a new chat?" first once the chat has messages) |
| `metaBusinessAgent.confirmRemove.title` | Remove “{name}”? — every remove button (FAQ, instruction, website, file, test number) asks first; removing a draft row inside a form that is not yet saved does not |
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
| `metaBusinessAgent.enable.payment` | Meta refused to turn on the AI for everyone. Add a payment method to your Meta Business Agent account (Billing & payments → Accounts → Meta Business Agent accounts) and check conversation routing. |
| `metaBusinessAgent.enable.addBilling` | Add in Meta Billing |
| `metaBusinessAgent.enable.routing` | Choose Meta Business Agent to answer first on this number. |
| `metaBusinessAgent.enable.review` | Meta is still reviewing this agent. Try again once the review is done. |
| `metaBusinessAgent.enable.openBusinessSuite` | Open Business Suite |
| `metaBusinessAgent.enable.afterFixing` | After fixing it in Meta, press “{action}” again. |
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
| `metaBusinessAgent.errors.paymentRequired` | Meta refused to turn on the AI for everyone. Add a payment method to your Meta Business Agent account (Billing & payments → Accounts → Meta Business Agent accounts) and check conversation routing. |
| `metaBusinessAgent.errors.routingSetupRequired` | Choose Meta Business Agent to answer first on this number in Meta. |
| `metaBusinessAgent.errors.reviewRequired` | Meta is still reviewing this agent. Try again once the review is done. |
| `metaBusinessAgent.errors.storeEmpty` | Add at least one product to your store first. |
| `whatsapp.tabs.metaBusinessAgent` | AI Agent (Meta) |
