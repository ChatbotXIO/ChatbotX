# AI Platform and AI credits

AI Platform lets a workspace use AI without its own provider key. It runs on a
key held by ChatbotX (root tenant) or by the workspace's reseller, and the
workspace owner pays in **AI credits** priced from the tokens the provider
actually reported. To the rest of the product, AI Platform is one more
provider value, `aiPlatform`. AI Agents, the AI flow steps, the conversation
summarizer and AI file embeddings can all use it.

This page is the reference for developers and agents working on it. It covers
how a key is chosen, how a call is priced and charged, the "one file, one
embedding model" rule, the public API, operations and known limits.

## Concepts

| Term | Meaning |
|---|---|
| Key owner | The tenant whose key a workspace uses: the root tenant (ChatbotX), or the reseller that owns the workspace's tenant. |
| Active provider | Each key owner stores keys for `openai`, `gemini`, `claude` and `deepseek`, but only one row is `isActive`. Every AI Platform call of its workspaces goes to that provider. |
| Enabled models | `PlatformAiModel.isEnabled` controls availability. `PlatformAiModel.pricing` stores the **cost price** in micro-USD. Only enabled models run. A step that names a disabled model runs the capability's default: the admin's choice (`defaultModels`) while it is still enabled, otherwise the first enabled model in list order (`PlatformAiModel.position`). |
| Capability | What a call needs: `chat`, `imageInput`, `fileInput`, `imageGenerate`, `imageEdit`, `speechToText`, `textToSpeech`, `embedding`. Each model the owner lists (`PlatformAiModel.capabilities`) says what it can do. Claude and DeepSeek have no embedding in the suggestions. DeepSeek has no image input. |
| Model list | `PlatformAiModel`: the models an owner offers per provider (see "Model list"). Starts empty; nothing is seeded. |
| Credit | 1 credit = $0.001 for every tenant. This is a code constant; there is no rate column. |
| Markup | `Tenant.aiCreditMarkupBps` (default 3000 = 30%). The root admin sets it for root users, and each reseller sets it for its own users. |

## How a key is chosen

The key is chosen by `Workspace.tenantId`, which is fixed when the workspace is
created. It is **never** chosen by the domain being browsed: the worker has no
domain.

| Workspace | Created on | Key | Credits charged |
|---|---|---|---|
| X's | chatbotx.io (root) | ChatbotX | X's credits, cost + ChatbotX markup |
| X's (X is a reseller) | X's white-label domain | X's | **none** (`free`: owner = key owner); usage still recorded at cost |
| customer A's | X's white-label domain | X's | A's credits, cost + X's markup; X's pool untouched |

- A reseller tenant without an owner, or without a key, is `notConfigured`. It
  **never** falls back to the ChatbotX key.
- An agency-style reseller (one account owning many client workspaces) is
  `free` everywhere, and bills its clients from the Usage tab. For the system
  to charge each client, each client must own their workspace.
- Code: `resolvePlatformGrant` (`packages/business/src/ai-platform/runtime.ts`,
  server-only) and `resolveAiPlatformKeyOwner` (`key-owner.ts`).
- A workspace that turned AI Platform off (`Workspace.aiPlatformEnabled =
  false`, the default) is refused before any key is read.

## Pricing

`packages/business/src/ai-platform/pricing.ts` is pure: it uses `bigint`
throughout and rounds once.

- `token`: input and output tokens × their cost per 1M tokens.
- `embedding`: input tokens × cost per 1M tokens.
- `perMinute` applies to OpenAI `gpt-transcribe`. The draft accepts USD per minute and saves an integer `microUsdPerMinute` from 0 to 1,000,000,000. At $0.0045/minute with 30% markup the public `creditPrice` is `{ "type": "perMinute", "perMinute": 5.85 }`. Billing uses the provider duration in milliseconds, with `durationInSeconds` as fallback. The numerator is duration × rate. Divide by 60,000 for reported micro-USD and multiply by (10,000 + markup bps) / 600,000,000 for milli-credits. Round each result up independently. Missing duration triggers a reconciliation warning.
- `perCall`: a fixed cost per call for models without compatible token pricing or reported usage.
- Image token pricing charges all text + image input tokens at the image-input
  rate, with a separate image-output rate. Speech token pricing charges all
  text + audio input tokens at the audio-input rate, with a separate output rate.
  Provider totals are used directly; input detail counts are not added again.
- OpenAI text-to-speech stays per call: its SDK returns audio without token
  usage. Token-priced TTS runs are refused before calling the provider. Rates
  published only per minute or character are not converted into token prices.
- Credits charged = `ceil(cost × (1 + markup))` to the milli-credit. A tiny
  non-zero cost never becomes free.
- A model with no price charges nothing and is logged. Missing token counts
  count as 0 and are logged with the provider and model.

### Metering and cost comparison

The Google adapter returns aggregate image output and omits embedding token counts on single and batched calls. Paid Gemini image generation and editing require an explicit fixed call rate for a fixed image count and size. Paid Gemini embeddings with positive rates are unavailable. A key owner's free grant and intentional zero rates can still run. Admins see the retained values and the reason for review.

`reference-cost.ts` estimates standard cost separately for comparison in logs. Its rate fixtures were reviewed on 2026-12-19 against [OpenAI](https://developers.openai.com/api/docs/models/gpt-5.4), [Gemini](https://ai.google.dev/gemini-api/docs/pricing), [Claude](https://platform.claude.com/docs/en/about-claude/pricing) and [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/). Update the fixtures and condition labels when those rates change. Cache reads and writes come out of total input. Output already includes reasoning. Missing cache counts, unknown Claude write TTL, ambiguous Gemini routing and DeepSeek weekday peak windows without a holiday calendar can leave the estimate incomplete. Only the saved rates drive quota and Daily.

## Credits and charging

Credits live on the workspace owner's `UserQuota` row. Each column has a single
writer:

- `aiCreditLimit` (`numeric(20,3)`): written **only** by enterprise
  `publishEntitlements` (top-up grants). No OSS path writes it.
- `aiCreditUsed` (`numeric(20,3)`): written **only** by OSS, as an atomic SQL
  increment (`incrementAiCreditUsed`).
- Remaining credits = `limit − used`, computed in SQL. It may go slightly
  negative.

Charging is an AI SDK middleware at the model factory
(`packages/ai/src/server/platform/`):

1. On the **first** provider call of a run (one reply or one step run, one
   model instance), the middleware checks that remaining credits are above 0.
   If they are not, the call is refused with `creditsExhausted` before the
   provider is called.
2. Every call that **succeeds** is charged once, by the usage it reported.
   Each tool step of a multi-step agent run is a call, so it is charged.
   Later steps of a run are never refused, which is why the balance can go
   slightly negative.
3. A failed, errored or cancelled call is never charged. A stream cut before
   `finish` is not charged.
4. A charge that fails (database) is logged, and the AI result is still
   returned.
   A missing quota update result is a failed debit. A negative balance triggers a warning. Each charging attempt has a log correlation id. Missing usage and failures writing quota or Daily require manual reconciliation. Daily records measured cost at the configured price and the actual credit debit. A second finish event in the same stream cannot debit twice. Cross-process replay requires external reconciliation.
5. Provider errors are masked (`maskPlatformError`): no key, URL, request or
   body text reaches the caller.

Speech and transcription models have no AI SDK middleware, so
`withPlatformSpeechBilling` / `withPlatformTranscriptionBilling` wrap them by
hand. `doStream` is left out, so no call can bypass billing.

Every charge also upserts `PlatformAiUsageDaily`, one row per (day, tenant,
owner, workspace, provider, modelKey), with calls, tokens, transcription time
(`audioDurationMs`), cost in micro-USD and
credits charged. A `free` run records its cost with 0 credits.

Make a **new** platform model per run: the credit check runs once per
instance.

## Agents and steps

- An AI Agent whose model is `aiPlatform` falls through to its next BYOK model
  when AI Platform fails (no credits, disabled, not configured).
- The 9 AI flow steps can pick AI Platform. A step that needs a capability the
  active provider lacks (for example text-to-speech with Claude) fails with
  `capabilityUnavailable` and is not charged.
- The conversation summarizer may use an agent's AI Platform model, and is
  charged.

## Embeddings: one file, one model

AI files and conversation sources (document or URL context) can be embedded
through AI Platform when the workspace has no OpenAI or Gemini key of its own
and the active provider is OpenAI or Gemini.

- **Which model.** `aiPlatformWorkspaceService.getEmbeddingAvailability` is the
  single decision, and every gate, badge and worker uses it. The order is: the
  workspace's own OpenAI key, then its own Gemini key (never charged), then AI
  Platform, then `none`.
- **Same model on both paths.** Each provider embeds with exactly one model on
  both paths: OpenAI `text-embedding-ada-002`, Gemini `gemini-embedding-001` at
  1536 dimensions. Switching between an own key and AI Platform on the same
  provider never needs reprocessing. A vector that is not 1536 wide is refused
  and not charged.
- **The key column.** `AIFile.embeddingModelKey` and
  `AIConversationSource.embeddingModelKey` (`provider:model`) record which
  model produced the vectors.
  - Reprocessing pins the file to the current model. A model change sends
    every kept chunk back to `pending`.
  - Vector writes only happen while the key still matches, so a job that ran
    across a provider switch stores nothing.
  - Search reads only files with the query's key, or `NULL` (embedded before
    the column existed).
- **After a provider switch.** Files of the old model are skipped by search
  and show "needs reprocessing" (`embeddingOutdated` in the API). The customer
  reprocesses them with `aiFiles.reindex`, which costs credits on AI Platform.
  A search that finds nothing while such files exist logs
  `Knowledge search skipped files embedded with another model`.
  - Conversation sources of the old model are processed again on their next
    read.
  - A conversation source is only chunked when something can embed it.
    Without a provider or credits it ends `error` and is retried on the next
    read.
- **Gate.** The gate before create, reindex, search and template install
  answers 400 `noEmbeddingProvider` when nothing can embed, and 402
  `aiPlatformCreditsExhausted` when AI Platform would embed but no credits are
  left.
- **One job per chunk.** Only one job embeds a chunk at a time, through a
  Redis claim `ai-file-embedding:claim:<id>` held for 120 s. This means a
  reindex that re-queues pending chunks cannot charge a chunk twice.

## Public API

Exposed through `apps/builder/src/features/ai-platform/api/public.ts`, also as
CLI commands and MCP tools:

| Operation | Route | Token |
|---|---|---|
| `aiPlatform.get` | `GET /v1/ai-platform` | `integrations` scope, read-only allowed |
| `aiPlatform.update` | `PATCH /v1/ai-platform` (`{ enabled }`) | `integrations` scope, full |

- `get` returns the workspace's status, its enabled models with their price in
  **credits after markup**, and the owner's credits (`limit`, `used`,
  `remaining`, in credits, 3 decimals). It **never** returns a cost price or
  the markup.
- Turning AI Platform on while it is not configured is a declared 422
  `aiPlatformNotConfigured`. Turning it off always works. The change goes
  through `workspaceService.update`, which drops the cache and writes an audit
  entry.
- AI files add `embeddingOutdated` and `embeddingTarget` (provider, model,
  whether it is AI Platform) to the file resource. The search result's
  `files[]` carries `embeddingOutdated` too.
- The admin and reseller operations below are exempt from the public API, like
  every admin feature.

## Admin and reseller pages

- `/admin/ai-platform` (super admin, root keys) and `/manage/ai-platform` (a
  reseller, its own tenant only). Both render the same components and differ
  only in the scope kind; the scope is resolved on the server from the session.
- One sidebar item, two sub-pages switched by route tabs (`AppTab`). The bare
  `/admin/ai-platform` and `/manage/ai-platform` redirect to `/providers`.
  The shared layout shows the scope (ChatbotX, or the reseller's brand name)
  and the running provider; every page re-checks the scope itself.
- **Providers & pricing** (`…/ai-platform/providers`): four figures (running
  provider, markup, enabled models, things that need attention), the provider
  list on the left and the selected provider's models on the right.
  - Keys are encrypted and never shown again. Switching the running provider
    asks for confirmation and warns that AI files embedded with the old
    provider must be processed again (at the customers' credits). The running
    provider's key cannot be removed: switch first.
  - Prices can be set before a key exists. `PlatformAiProvider.secret` is
    nullable: saving models for a provider with no key creates the row without
    one, and saving the key later keeps the prices. A row with no key is never
    active (`setActiveProvider` answers `keyNotFound`), and the runtime and the
    key-rotation script skip it. The detail panel shows the table with a notice
    and an "Add key" button.
  - The model table lists the owner's models (see "Model list") in four
    groups (chat, embedding, image, speech) with Input / Output cost, separate
    selling Input / Output in USD
    and an example call broken down into input/output USD, total USD and
    credits (1,000 input + 200 output tokens, or one call). The example credit
    total uses the runtime's once-rounded milli-credit calculation. The speech and image selectors show each unit. GPT Transcribe shows a 60-second example. Changing the provider key clears the draft price for review and preserves the stable flow id. It searches by name or id and filters by type
    and "only enabled". Each model has an on/off switch; the price inputs stay
    editable while it is off. A complete price typed for an off model is kept
    in `PlatformAiModel.pricing` with `isEnabled = false`. Saving an incomplete
    price on a disabled model clears that price. An
    enabled model without a valid cost price is highlighted and counted in the
    bar pinned under the table (unsaved changes, errors, Discard, Save); a
    running provider without a chat model and a refused save show in a banner
    above it. With no model listed, an empty state points to "Suggest models".
  - "Default for": each enabled model lists its capabilities as buttons; the
    filled one is the model's current default. Clicking another model's button
    makes it the default of that capability. The choice is stored per provider
    in `PlatformAiProvider.defaultModels` (`{ capability: model }`) and must
    be an enabled model of that capability. At run time
    `defaultModelFor({ preferred })` uses it while that model is still enabled,
    otherwise the first enabled model in list order. The grant carries it as
    `defaultModels`. Embedding has one model per provider, so its choice is
    fixed. A model added from the suggestions remembers the capabilities it was
    suggested as default for (`suggestedDefaultFor`): the first time it is
    switched on, it becomes the default of those capabilities, unless another
    enabled model already serves them.
  - Order: the arrows on a row move it within its group. The saved order
    (`position`) is the display order and the fallback default (first enabled
    model of a capability).
  - First switch the model off, clear its explicit defaults and Save. The
    removal button stays disabled until that configuration has been saved.
    A retiring model shown automatically as off still offers Save to persist
    that state before deletion.
    Removing then marks the row in the draft (dimmed, with a restore
    button); Save soft-deletes it (`deletedAt`) and removes its retained
    disabled price. Discard or restore
    cancels a pending removal. Adding the same id again restores the deleted
    row, and usage rows keep its name. The service rejects overlaps between
    removed models and either price list, and the active provider must retain
    at least one chat model. This admin operation uses the same
    scope-authorized model-save action (public API exemption, invariant 23).
  - **Get provider prices** fetches OpenAI directly from its official
    `https://developers.openai.com/api/docs/pricing.md` document, including the
    rows behind "All models". It selects Standard short-context text rates
    explicitly; Fast, Ultrafast, Batch, Flex, cached-input and fine-tuning rates
    cannot replace those values. Whisper's published product name maps
    explicitly to `whisper-1`. Other providers use
    `https://models.dev/api.json?type=all`. Fetches happen on demand (15-second
    timeout, bounded 16 MiB response, no API keys or credential writes). The
    preview names the actual source (OpenAI or models.dev), links official pricing
    and shows retrieval time, not a claim of when a price was updated. Only
    exact direct-provider/model matches with compatible token units are offered;
    missing data stays unavailable rather than being treated as free. OpenAI
    image and speech prices retain their original reference units. Image input/output
    and transcription audio-input/text-output token rates can be applied using
    the shared-input rule above. Select all includes compatible media quotes;
    changing an existing call price to token pricing requires explicit selection.
    GPT Transcribe can apply the published minute estimate. GPT-4o Transcribe uses audio input and text output rates. Character-only and unsupported TTS quotes require a manual call price. A document layout change fails the lookup
    rather than silently switching OpenAI back to a third-party source.
    Context-tiered prices are labelled as
    base rates and require explicit selection. Other time/cache/contract rates
    may differ: these are reference prices, not account-specific invoice rates.
    Blank prices are preselected only when no entered value would change;
    changed prices require selection. The compact preview shows model, current
    and provider prices; tier and unit explanations live in info tooltips.
    The header checkbox selects/clears every compatible changed or missing
    price, including tiered prices after that explicit click, and shows a
    mixed state for partial selection. Unchanged and incompatible prices are
    excluded. Applying fills the draft only, preserving
    enabled models/defaults; **Save models** commits through the existing action.
    A failed lookup leaves all prices unchanged and supports retry.
    The authenticated lookup checks the existing platform/reseller scope before
    fetching. It is platform administration, exempt from the workspace public
    API under invariant 23; the workspace API/CLI/MCP surface is unchanged.
  - A "Pricing rules" card restates what the server enforces.
  - The markup is typed in percent and applies on save, without confirmation;
    an example line shows what $100 of cost price becomes while typing.
- **Usage** (`…/ai-platform/usage`): `PlatformAiUsageDaily` of the caller's
  tenant only. Filters live in the URL (`range` 7 / 30 / 90 / custom with
  `from` / `to`, `email`, `workspace`, `provider`, `model`); days are UTC.
  Five totals over everything the filters match (calls, tokens, cost price,
  credits charged, gross margin) and one row per day × account × workspace ×
  provider × model, with a gross margin column and keyset "Load more". Gross
  margin = credits charged as USD (1 credit = $0.001) − cost price, in
  integer micro-USD.
- There is no account credit lookup here: limits are written by enterprise
  billing only.

### Model list

The models an owner offers are rows of `PlatformAiModel` (one row per
owner, provider and model; owner `userId IS NULL` is ChatbotX, otherwise the
reseller). The list starts **empty**: nothing is seeded and nothing is shared
between owners, so a reseller's edits never touch ChatbotX's list.

| Column | Meaning |
|---|---|
| `modelKey` | Stable model id used by flow steps and daily usage. |
| `isEnabled` | Allows a live, priced model to run on the active provider. |
| `pricing` | Validated JSONB cost price. May be null while disabled. |
| `name` | Label shown to admins and workspaces. Editable. |
| `providerModelId` | The key sent to the provider's API. Editable, except for embedding models. |
| `capabilities` | What the model can do. Fixed when the model is added. |
| `position` | Display order; the first enabled model of a capability is its default unless `defaultModels` says otherwise. |
| `suggestedDefaultFor` | Default candidates until first enable. Cleared transactionally on first enable, even if another model already serves that capability; stays cleared across deletion/restoration. |
| `retirementDate` | The provider's announced shutdown. A model retiring within 30 days is never offered or run, and cannot be enabled. |
| `deletedAt` | Soft delete. |

- **Suggest models** (`platformAiSuggestedModels`,
  `packages/business/src/ai-platform/suggested-models.ts` (re-exported by `@chatbotx.io/ai/models`)) is the only seed.
  It is defined apart from the BYOK model lists, so the two change
  independently. The dialog lists a provider's suggestions; only the ids the
  admin ticks travel to the server, which looks the rest up and adds them after
  the provider's current models (in suggestion order when the provider is
  empty), switched off. A model already listed is shown as added. Changing the
  suggestions needs no migration.
- **Add model** adds one model by hand (id, name, key, capabilities).
  Embedding models can only come from the suggestions.
- **Embedding** is fixed to `embeddingModelOf` (`text-embedding-ada-002` for
  OpenAI, `gemini-embedding-001` for Gemini) so an own key and the AI Platform
  share one `embeddingModelKey`: the suggestion is exactly that model, its key
  cannot be edited, and a manual add of another embedding model is refused.
- A model that is enabled or is a saved default cannot be deleted. Turn it off, clear its defaults and save first; a combined disable/delete is refused. Configuration writes take an owner advisory lock before reading, so concurrent adds, saves and deletions cannot bypass limits or first-enable checks.
- Names, keys, order and deletions are written by `saveModels` in the same
  transaction as the prices (`planEntryEdits` validates, `applyEntryEdits`
  writes). Adding goes through its own actions
  (`addAiPlatformModelAction`, `addAiPlatformSuggestedModelsAction`) and is
  refused in the UI while the table has unsaved changes. All of it is platform
  administration, exempt from the workspace public API (invariant 23).
- Reads: the runtime and the workspace status read the owner's entries cached
  under the credential tag (`ai-cred:*`), so every write that drops that tag
  drops both. The grant carries `catalog` (the active provider's models by
  capability) and `modelEntries` (stable id and provider key), built from the
  entries, so `packages/ai` needs no catalog of its own.
- Migration `20261219051738_ai_platform` creates the provider, model and daily
  usage tables, adds the tenant markup, workspace toggle and embedding keys.
  Databases with the earlier local tables require a one-time data conversion.
- Admin DTOs expose `model`, `providerModel` and `retiresAt`. The repository
  groups live prices into `models` and `disabledModels` for each provider.
  Transcriptions use the reported duration or fall back to `durationInSeconds`.
  Daily totals count this time once, independently of token counts.

## Operations

- **Retention.** `purgePlatformAiUsage` runs daily at 03:45 and deletes Daily
  rows older than 400 days in bounded batches (each batch is picked once by a
  `MATERIALIZED` CTE). It is safe to re-run. `PlatformAiUsageDaily` is
  `retainedBilling` in workspace purge.
- **Encryption.** Keys are stored encrypted with an AAD bound to the row. A
  credential row is cached only as ciphertext and decrypted per call.
  `packages/database/scripts/rotate-encryption-key.ts` re-encrypts
  `PlatformAiProvider`.
- **Local credits.** Until the billing portal sells credits, `aiCreditLimit`
  is 0 and every non-free call is refused. For local testing only:
  `pnpm tsx scripts/platform-ai/set-ai-credit-limit.mts --tenant-id 1 --email <email> --limit 10000`.
  The script refuses a non-local `DATABASE_URL`.
- **Real-provider smoke test (manual, not CI).**
  `scripts/platform-ai/smoke-real-providers.mts` calls each provider whose key
  is in the environment through the real middleware, and prints token counts
  and credits at sample prices. It writes nothing. Run it before merging and
  after every AI SDK upgrade. Providers report usage differently (cached
  tokens, reasoning tokens, images).
- **DB tests.** `pnpm --filter @chatbotx.io/database test:db:parallel ai-platform`
  covers concurrent increments, Daily upserts, database defaults and CHECKs.

## Known limits and open risks

- **Silent agent after a provider switch.** An AI Agent searches only files of
  the current model. After the active provider changes, its knowledge answers
  nothing until the customer reprocesses the files. This is by design (manual,
  paid reprocessing). The only signal is the badge and a server warning.
- **Lost charge.** A chunk embedded across a provider switch is charged but
  its vector is not stored.
- **Overspend.** `aiCreditUsed` can pass `aiCreditLimit` slightly after a
  multi-step run. The next run is refused until more credits are granted.
- **Contention.** Many parallel runs of one owner contend on one `UserQuota`
  row. Measure in production; a Redis live counter is the fallback.
- **Default token reach.** The default `{{api_key}}` token (full, every scope)
  can call `PATCH /v1/ai-platform` from a flow's HTTP Request step. This was
  accepted, and every toggle is audited.
- **Legacy files.** Files with a `NULL` key (embedded before the key existed)
  are compared with any query model until they are reprocessed.
