# Platform AI providers

A platform admin can configure one shared API key per AI provider — the five
AI Agent providers (OpenAI, Gemini, Claude, DeepSeek, Muse) and the one
fixed-endpoint AI Router provider (TypeSafe Direct). A white-label reseller
can register their own keys for the same providers (see "Reseller keys").
OpenRouter has no platform key: a workspace uses it with its own key only.
A workspace can then opt a connected AI integration, or an AI
Router connection, into **"Use the platform key"** instead of entering its
own. The workspace confirms in a popup (public API: `acceptedPlatformKey: true`)
that its AI traffic will use the platform's key; the confirmation is recorded
in the audit log. There is no notice link or version to maintain.

**The platform key runs only the models its admin enabled, and charges for
them.** It behaves like BYOK for everything else — `maxOutputTokens`, web
search native tools, the request shape — but:

- the key itself is never stored on, or readable from, the workspace's
  integration row — it is resolved fresh on every call from
  `PlatformAiCredential`;
- every HTTP request made with it passes through an **admission** check first:
  the kill-switch, the credential's `enabled` flag, the **model policy** and
  the AI **surcharge** (see "Model policy" and "AI surcharge");
- a (model, capability) with no policy row on the serving credential is not
  available — never a fallback to another credential's policy. BYOK is never
  subject to policy or surcharge.

## Model policy

`PlatformAiModelPolicy` (one row per `(credentialId, model, capability)`;
cascade-deleted with the credential) is the allowlist **and** the price list of
one credential. A row means "enabled"; `deductionMessages` is the number of bot
messages charged for **each provider call**, whatever the prompt or output
length (fixed per call, not per token — set it for a typical request of that
model, not the shortest).

- **Capabilities:** `chat` (AI Agent, Generate Text, Extract Data, Analyze
  Image, translation, post writers…), `imageGenerate`, `imageEdit`,
  `speechToText`, `textToSpeech`, `embedding`, `routerEvaluation` (AI Router
  incoming-message evaluation and comment moderation) and `imageSegment`
  (Muse SAM). The price key is provider + model + capability.
- **Minimum:** `deductionMessages >= 1`, except `embedding` which may be `0`
  (enabled but free: gated by policy, no charge, no breakdown row). Embedding is
  one request per chunk, so the editor warns that the unit is *per call*;
  `routerEvaluation` warns the same (each evaluated message and each moderated
  comment).
- **Catalog:** typed and server-owned in
  `packages/database/src/partials/platform-ai-catalog.ts` (model ids come from
  `partials/ai-models/`, re-exported by `@chatbotx.io/ai`). Admins toggle rows
  and enter a price; they never type an AI Agent model id. Only TypeSafe Direct
  (no static catalog) takes admin-entered model ids. A test keeps the catalog in
  step with the model enums.
- **Editing:** the key and its models are **one form** (`ModelPolicyFields`
  inside the provider card's edit dialog; `/admin/ai-providers`,
  `/manage/ai-providers`) and **one save**: the key, its switch and its whole
  policy are written by `platformAiCredentialRepository.saveWithPolicy` in one
  transaction (the credential upsert takes the row lock, then the policy is
  replaced under it), so two concurrent saves never union and a key is never
  stored on without its models; the audit event records the switch, a key
  replace, and added, removed and re-priced rows. The server action takes the
  slot `(scope, provider)`, never a `credentialId`, and resolves the row
  through `resolveAiProviderScopedUserId`. A blank key keeps the stored one, so
  the models can be edited alone.
- **A key can only be on with its required model.** `enabled = true` needs at
  least one enabled row for the capability its kind needs
  (`requiredPlatformAiCapabilityFor`: `chat` for an AI Agent key,
  `routerEvaluation` for an AI Router key); image, audio and embedding rows are
  optional. `aiPlatformCredentialService.saveSlot` checks it before the key is
  verified and rejects with `aiPlatformRequiredModelMissing` (422); the form
  disables the switch with the same rule. A key that is **off** may be saved
  with no models (a draft). Because of this, a workspace never meets a platform
  key that is on but has no chat model.
- **AI Files need the embedding row.** Because the embedding row is optional, a
  key can be on with chat models only. `aiFileService.assertEmbeddingProviderConfigured`
  (create, reindex, knowledge search, template stage) therefore also requires an
  enabled `embedding` row for the model the resolver pins
  (`knowledgeEmbeddingModelByProvider`, shared with `resolveEmbeddingModel`) and
  rejects with `noEmbeddingProvider`, `data.reason = "modelNotEnabled"`. It reads
  the already-fetched `getAvailability().models`, so there is no extra query and
  BYOK rows skip it. The runtime admission gate stays the real stop.
- **A connection with no model starts on the first enabled chat model.** When a
  workspace connects with the platform key and sends no `model` (the form and
  the public API both omit it), `acceptPlatformConnection` returns
  `defaultModel`: the first enabled `chat` row in the provider's catalog order
  (models outside the catalog last), and `connectFromCredentials` stores it.
  A `model` that is sent or already stored is never replaced; if it is not
  enabled the connect fails with `modelNotEnabled`. Switching an existing
  connection to the platform key (PATCH) keeps its stored model.
  Policy editing is platform administration, exempt from a public procedure
  (invariant 23); only the read side is public — `models` on
  `GET /v1/integrations/ai-platform-providers` (AI Agent) and the Decision
  platform-providers route (AI Router), each returning the enabled rows of the
  credential that serves the workspace, with no `scope` field.
- **A new key starts off, with models chosen in the same dialog.** The card of
  a key that is off and has no models shows "no model enabled"; each model is
  switched on in the editor with its own price, and Save stays disabled until
  at least one model is enabled.
- **Where a model is checked on save** (one shared gate,
  `aiPlatformCredentialService.assertPlatformModelAllowed`, so UI and public API
  behave alike): connecting or changing an AI integration on the platform key,
  AI Router connection `modelCatalog` (must be a subset of the enabled TypeSafe
  models) and `DecisionProfile.model`, inbox translation settings, social post
  feed AI model, and **flow publish** (`flows.publish`, `flows.validate`,
  `flows.create` with `publish: true`). Draft saves and template install never go
  through the publish gate: a model not enabled there is only stopped later by
  the runtime gate (`modelNotEnabled`), with no warning at save time.
- **Adding a model-bearing setting later** must call that same gate when its
  credential source is `platform`.

### Runtime gate and caching

Per request, `findGateRow` reads in **one** query the credential's `enabled`
flag and the policy row. The result is cached by `withCache` (key
`platform-ai-gate:{credentialId}:{model}:{capability}`, **30 s**, including
"not enabled" and "credential gone"), and the display lists (public `models`,
pickers, editor) with a 60 s TTL. Both share the tag
`platform-ai-policy:{credentialId}`, invalidated right after commit on saving a
policy, saving/replacing/removing the credential. So a change usually applies on
the next request and **at most 30 s** later if an invalidation races or Redis
fails; this is the same cache-plus-tag pattern as the API-token and quota gates.
Quota is never read from this cache (the charge reads it through `getForUser`, which has its own 60 s row cache, and the live Redis counter).
To get instant effect, drop the cache in `assertModelEnabled` and call
`findGateRow` directly.

## Admission framework

`admitPlatformCall(grant, call)` (`packages/business/src/ai-platform-credential/admission.ts`)
runs exactly once per HTTP request made with a platform key — called from the
fetch wrapper `createPlatformAdmissionFetch` (`packages/ai`, wraps every
provider SDK instance and the direct Muse/SAM `ky` calls) and from
`decisionConnectionService.postDecision` (AI Router). Resolving a grant,
building a model instance, or listing availability never calls it. It is async
and **must be awaited**; it returns a handle
`{ requestId, settle(outcome), release() }` the caller ends from the HTTP
outcome (a no-op handle when nobody is charged).

`call = { provider, model, capability }` is fixed per provider instance:
`resolveProviderAuth`, `getAIModel`, `createAIProviderInstance` and
`resolveDirectProviderAccess` require it, so a platform provider instance can
only call the model it was built for. Every runtime entry point passes its own
capability.

Every refusal throws `AiPlatformAdmissionError` (never retried; the request
never leaves the process). Its `reason` is `aiPlatformAdmissionReasons` =
`aiPlatformUnavailableReasons` + `modelNotEnabled` (no policy row for this
model/capability) + `quotaExceeded`. The public/display enum
`aiPlatformUnavailableReasons` is unchanged.

## AI surcharge

The surcharge (`deductionMessages`) is taken from the **same** `botMessages` /
`monthlyBotMessages` counters as sent bot messages (one quota source); the
usage screens therefore include the AI surcharge. The breakdown lives in
`PlatformAiUsageDaily.deductionTotal` (data only, no UI yet). The mode comes
from the grant alone (table in "Grant handoff for billing"): `platform`,
`subAccountOnly` or `none`.

**Charge** (before the request is sent) works like a bot message: no
transaction, no `SELECT … FOR UPDATE` and no per-request row.

1. Read the effective quota of every level (`getForUser`, cached 60 s; default
   plan overlaid on cloud) in the order owner pool → sub-account row, and
   snapshot each row's `monthlyBotMessagesPeriodStart`.
2. Admit `deductionMessages` on the live Redis counter of **both** metrics at
   every level in one atomic Lua call (`admitWithinLimit` with `count` and
   `headroom`). An unlimited metric is still counted. A refusal takes back every
   unit already admitted (`decrementLiveIfPresent`, no cold-seed).
3. One autocommit upsert per level adds the deduction to `botMessagesUsed` and
   `monthlyBotMessagesUsed` together (`UserQuota` row created if missing). No lock
   is held across statements, so workspaces under one reseller no longer queue
   on the pool row. If an upsert fails, the levels already written are refunded,
   the rest are taken back from Redis, and the error propagates (retryable).

If Redis is down, step 2 falls back to the cached DB usage (a soft gate: it can
overshoot a little, never blocks everything); step 3 still writes the DB.

- **Check:** only finite metrics are checked, and the charge needs
  `limit - used >= deductionMessages + 1` (`PLATFORM_AI_RESERVE_HEADROOM`). The
  `+1` is neither charged nor held for the reply: it only lowers the chance the
  reply is blocked right after, it is **not** a guarantee (concurrent AI calls
  can share it).
- **Fully unlimited quota** (every metric at every level is `null`):
  `platform` on cloud → `quotaExceeded`; `platform` on self-hosted
  (`!isCloud()`) → runs uncharged (no counters, no breakdown); `subAccountOnly`
  → allowed and still counted. A **mixed** quota (e.g. lifetime finite, monthly
  `null`) is not unlimited: it is checked on the finite metrics and both are
  consumed.
- **Effective limit** is the one `getForUser` computes (default plan for a
  missing row or `planStatus = null`, cloud only); top-up is already inside
  `botMessagesLimit`.

**Settle / release** use an in-memory handle (`{ settle, release }`); the first
one called ends the request, a later call is a no-op (never refund a settled
request, never refund twice). Neither throws, so the SDK cannot retry an
already-served request:

| Outcome | Quota | Breakdown (`PlatformAiUsageDaily`) |
|---|---|---|
| 2xx (settled at the headers; streams are not wrapped) | charged | `chargedRequests` +1, `deductionTotal` +N |
| ≥ 400, or a final 3xx | refunded (`botMessages` always; `monthlyBotMessages` only if the row's cycle still equals the snapshot) | `releasedRequests` +1 |
| fetch threw before the request left (DNS, refused/unreachable connect, connect timeout, TLS handshake — `isRequestNotSentError`) | refunded | `releasedRequests` +1 |
| fetch threw otherwise (reset/timeout after sending), aborted after `baseFetch` | kept | `chargedRequests` +1, `unknownRequests` +1, `deductionTotal` +N |
| aborted before `baseFetch` | refunded | `releasedRequests` +1 |
| process dies before settle/release | kept (already charged at admit) | nothing |
| a refund write fails | stays charged (logged at `error`) | `releasedRequests` +1 |

A provider ≥ 400 body still goes through `hidePlatformProviderError`. Each SDK
retry is a new request with a new `requestId`, so a failed attempt that was
released costs nothing; a BullMQ job retry is not de-duplicated. The `none` mode
and `embedding` rows at `0` charge nothing and record nothing.

**No per-request ledger.** One row per call across many workspaces grew without
bound and put a hot row lock on the owner pool, so it was dropped. The
per-request evidence is one structured `pino` log line per charged or released
request (`requestId`, `workspaceId`, `ownerId`, `credentialId`, `provider`,
`model`, `capability`, `chargeMode`, `deductionMessages`, `outcome`), kept as
long as the log retention. `PlatformAiUsageDaily` is `retainedBilling` in the
workspace purge registry (never cascades from a workspace); rows older than
400 days are deleted by the daily retention step of `flushPlatformAiUsage`
(03:17 UTC, bounded batches).

**Breakdown counters.** Each settle/release adds its counts to the Redis hash
`platform-ai-usage:pending` (one `HINCRBY` per counter, field = day, owner,
credential, mode, provider, model, capability, counter). The breakdown is
**display-only and best effort**: the authoritative charge is `UserQuota`.
Losing Redis drops, and a crash between the upsert and the `DEL` repeats, at
most one flush interval of counts.

**Jobs** (`scheduleQueue`, registered in `register-schedules.ts`):

- `flushPlatformAiUsage` every minute: renames `platform-ai-usage:pending` to
  `platform-ai-usage:flushing`, folds it into `PlatformAiUsageDaily` with one
  additive upsert per batch (rows aggregated by natural key first), then
  deletes the key. A `flushing` key left by a crash is finished first; a
  distributed lock keeps two workers from flushing at once (a held lock skips
  the tick). Not workspace-scoped.
- The earlier `sweepStalePlatformAiUsage` and `rollupPlatformAiUsage` jobs no
  longer exist (no rows to sweep or roll up); their names are in
  `RETIRED_SCHEDULERS` so a scheduler persisted in Redis is removed.

## Reseller keys (white-label)

`PlatformAiCredential.userId IS NOT NULL` is a reseller's own key, managed at
`/manage/ai-providers` (the same cards as `/admin/ai-providers`, scoped to the
caller). Which row serves a workspace is decided by `workspace.tenantId`, in
two flows that never mix:

| Workspace | Key used |
|---|---|
| Belongs to a reseller tenant (`tenantId !== ROOT_TENANT_ID`) | **Only** the row of `Tenant.ownerId`. No row → `notConfigured`; off → `disabled`; unreadable → `credentialUnreadable`. **Never** the ChatbotX key. |
| Root tenant | The row of `workspace.ownerId` if there is one, else the ChatbotX key. |

A row that exists decides alone: off, unreadable or rejected by the provider
never falls back to another key (ChatbotX would silently pay for a reseller's
broken key). The condition comes from `workspace.tenantId`, **not** from the
owner returned by `resolveCredentialOwnerIdForWorkspace` — that falls back to
`workspace.ownerId` when the tenant row is missing, which would reach the
ChatbotX key.

This is a deliberate difference from `PlatformCredential` (OAuth apps), where a
tenant that has configured nothing falls back to ChatbotX's app: an OAuth app
costs nothing per call, an AI key does. A sub-account only ever sees "Platform
key" as available or not; it cannot tell whose key it is. A reseller who has
not entered a key, or switched it off or deleted it, leaves every sub-account
without AI on the platform key (their own BYOK still works).

Rules:

- The reseller pays the provider. A key change (save, replace, off, delete)
  applies to **every** sub-account at once; availability projections are
  cached per owner and cleared by tag on save/remove. A missing row is cached
  as `{ exists: false }` for 300 s so a workspace without a reseller key does
  not hit the database on each AI call.
- Saving needs `canUseOwnCredentials`; removing does not (a reseller who lost
  the entitlement can still delete their key). A saved row keeps serving
  after a downgrade or suspension (grandfathered, like `resolveForOwner`).
- Sub-accounts (`User.tenantId !== ROOT_TENANT_ID`) cannot save a key: it
  would never be used. The nav item and page are hidden and the update actions
  answer 403; delete stays allowed to clean up an old row.
- Deleting a key removes the model policy attached to it (FK cascade);
  replacing it keeps the row id and so the policy. Re-entering a deleted key
  means configuring models and prices from scratch (the breakdown is unaffected:
  it stores `credentialId` as a snapshot with no FK).
- A reseller's policy is its own: a sub-account whose model is enabled only on
  the ChatbotX credential is refused. The reseller pays the provider; the
  surcharge is taken from the sub-account's row only, never the reseller's
  pool, and the reseller's own workspaces are not charged (policy still applies).
  The per-message send fee is unchanged.

### Grant handoff for billing

Every grant carries non-secret `credentialScope` (`"owner" | "platform"`),
`credentialId`, `credentialOwnerId` and `isTenantWorkspace`, besides `ownerId`
(the workspace owner, used for quota — never replace it with
`credentialOwnerId`). Admission loads the policy by `credentialId` and picks the
surcharge mode from the grant only — it never re-resolves the credential,
workspace or tenant (`chargeModeFor` in `usage-service.ts`):

| Grant | AI surcharge (`deductionMessages`) |
|---|---|
| `credentialScope = "platform"` (`chargeMode = platform`) | pool + row; finite quota required on cloud, uncharged on self-hosted when fully unlimited |
| `"owner"`, `ownerId !== credentialOwnerId` (`subAccountOnly`: sub-account on its reseller's key) | the sub-account's row only, never the reseller's pool; an unlimited row is allowed and still counted |
| `"owner"`, `ownerId === credentialOwnerId` (`none`: the key owner's own workspace) | none (like BYOK); the policy still gates the model, no breakdown row |

The per-message send fee (one message per bot message) is not part of
admission and is unchanged.

## Unavailability reasons

| Reason | Meaning |
|---|---|
| `notConfigured` | `PLATFORM_AI_PROVIDERS_ENABLED=false`, or no `PlatformAiCredential` row for this provider |
| `disabled` | Admin turned this provider off |
| `workspaceDeleting` | The workspace has a scheduled deletion or an in-progress purge |
| `credentialUnreadable` | The encrypted secret failed to decrypt |

Two more reasons exist only at admission (`aiPlatformAdmissionReasons`, not in
the public/display enum): `modelNotEnabled` (no policy row for the model and
capability on the serving credential) and `quotaExceeded` (the charge could
not be covered, or `platform` on cloud with fully unlimited quota).

A reason is never a bypass: every path (display, save-time check, runtime
resolve) returns or throws the same reason for the same cause.

## Kill-switch and rollout order

`PLATFORM_AI_PROVIDERS_ENABLED` (default `false`) must be set **the same on
every builder and worker replica** — a mixed rollout lets an old pod resolve a
credential the gate elsewhere has already blocked. Required order:

1. Apply and review the `PlatformAiCredential` migrations (PR-1, including the
   one that drops the unused `policy` column). Review the
   `DecisionConnection.credentialSource` migration (PR-5) separately — see
   below. Also apply the `PlatformAiModelPolicy` and
   `PlatformAiUsageDaily` migration **before** the code that
   reads them is published.
2. Deploy PR-1 through PR-3 with the gate `false` everywhere.
3. Confirm every builder and worker pod is on the new code (no old pod still
   processing or retrying a delayed job).
4. Flip `PLATFORM_AI_PROVIDERS_ENABLED=true` on builder and worker together.
5. Only now configure a credential at `/admin/ai-providers` — super admin
   only, itself gated by the same flag — and **declare its model policy in the
   same dialog** (provider card → Edit; turning the key on needs at least one
   chat model, or one router-evaluation model for AI Router). A model that is
   not enabled blocks every call made through it (`modelNotEnabled`): a hard
   cut, accepted because the feature is not released. Declare the policy of
   every credential in use before enabling enforcement; resellers must do the
   same at `/manage/ai-providers` or their sub-accounts have no AI.
6. Only now can a workspace opt in (PR-4 must already be deployed).

For the AI Router: apply and deploy the PR-5 migration to **every** builder
and worker replica before any workspace creates a `credentialSource: "platform"`
connection. A pod still on old code that reads a row with `credential: null`
fails to decrypt and falls into the router's existing `providerFailure`
fallback — annoying, not unsafe, but still worth sequencing correctly.

**Rollback**: flip the gate to `false` first. That alone stops every platform
runtime call (through admission); BYOK workspaces are never touched. The
`PlatformCredential` table (channel/payment credentials) is unrelated and
untouched by any of this, so rolling back the AI code never risks channel or
payment credentials.

## Runbook

- **Configure / rotate a provider's key**: `/admin/ai-providers` → edit the
  provider card → enter the new key (a blank key keeps the stored one) →
  Save. The key is verified live (`verifyAiProviderApiKey` for AI Agent
  providers, a conformance test for AI Router providers) before it is stored.
- **Revoke a provider**: toggle it off on the same card. Every workspace using
  it sees `disabled` on its next call (the runtime gate re-reads `enabled`
  per request, even mid agent tool loop); at most 30 s later if an
  invalidation raced or Redis failed. The ciphertext itself is never cached.
- **Change which models run, or their price**: provider card → Edit → change
  the models → save (a blank key keeps the stored one). Takes effect on the next request, at most 30 s
  later. A price change only affects requests after it; each request is charged
  the price in force when it was admitted (it is in the log line). Deleting the key deletes its policy;
  replacing the key keeps it.
- **Read the breakdown** (`PlatformAiUsageDaily` per day/owner/credential/
  model/capability, written by the minute flush): `chargedRequests` = charged;
  `releasedRequests` = refunded (provider did not serve it); `unknownRequests` =
  charged, may not have been served (network cut, timeout, abort after sending;
  also counted in `chargedRequests`). `unknown` is never refunded automatically
  — watch `unknownRequests` for abnormal rates; a manual refund is out of scope.
  Daily `deductionTotal` is the "of which AI surcharge" figure the usage screens
  do not split out. It can be a minute stale and, after a Redis loss or a crash
  mid-flush, slightly off; per-request evidence is the log line (search by
  `requestId` or `workspaceId`), and the quota itself is `UserQuota`.
- **Redis counter drift**: bot-message counters have no Redis ↔ DB reconcile.
  After a crash the live counter can sit above `UserQuota.*Used` (the send gate
  then blocks early, never late). The charge itself writes the DB on every call, so billing
  is unaffected.
- **Full kill-switch**: unset/flip `PLATFORM_AI_PROVIDERS_ENABLED` on builder
  and worker. Takes effect on the next HTTP request (admission), even mid
  agent-stream.
- **Encryption key rotation**: `rotate-encryption-key.ts` now also rotates
  `PlatformAiCredential.secret` (only the `{ apiKey }` blob — `enabled`
  is a plain column and never touches the AES key). It reports that
  group's scanned/rotated/skippedChanged/errors alongside the existing
  `PlatformCredential`, authorization and social-token groups, and only
  succeeds overall when every group has zero errors — keep
  `ENCRYPTION_KEY_PREV` set until it does.
- **Cost monitoring**: the surcharge is a fixed deduction per call, not per
  token (no token counts are stored). Compare the provider's own
  dashboard with the surcharge revenue per model; if cost exceeds it for any
  model, raise that model's deduction, or move to token-based billing (a separate
  phase).

For the provider-by-provider response fields, supported capabilities and gaps
in calculating actual API costs, see
[Tính chi phí AI từ response của provider](./ai-provider-response-cost.vi.md).

## What is out of scope

Token-based pricing, a report UI for the AI surcharge by model, automatic
refund of `unknown` rows, reserving room for the outbound reply, a
`usePlatformCredential`-style delegation flag
for AI keys, multiple keys or automatic key rotation, OpenRouter as a platform
key, `openaiCompatible`
and AI Router `systemOneCompatible` (both take a user-entered endpoint, so
the platform key can never go there), and any gateway (LiteLLM, Portkey).
