# Voice Channel — Plan 1: Core + Twilio — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a `voice` channel that answers inbound Twilio calls with the workspace Default Reply flow (Send Text + keypad quick replies, Get User Data by speech/keypad, Actions, Hang up), with the flow-builder restrictions for Voice.

**Architecture:** Twilio webhooks (builder route) validate the signature, keep per-call state in Redis and enqueue ordinary integration jobs; the worker runs flows unchanged and the voice integration's `sendMessage`/`sendFlowStep` speak replies through Twilio's live-call update API, queueing behind playback until Twilio's `/next` callback reports speech finished. AudioCodes is Plan 2 and reuses everything here except the Twilio-specific files.

**Tech Stack:** TypeScript, Next.js 16 route handlers, BullMQ worker, Drizzle/PostgreSQL, ioredis (Lua), Zod, Vitest, Twilio REST 2010-04-01 + TwiML (no Twilio SDK — plain `fetch`, as in the POC).

**Spec:** `docs/superpowers/specs/2026-11-26-voice-channel-design.md` (commit `eec21d2c2`). Read §5 (behaviour) and §6 (technical design) before any task.

## Global Constraints

- Channel type and integration type value: `voice`. Package: `@chatbotx.io/integration-voice` at `integrations/voice`.
- Twilio speech and TTS language fixed to `en-US`; no language setting anywhere.
- Silence rule: hang up after **10 s** with nothing playing, nothing queued, nothing pending; while pending, listen at most **60 s** then hang up.
- Spurious speech: drop `SpeechResult` with `Confidence` = `0` received within **2000 ms** of a live-call update that interrupted a listen.
- Voice quick replies: max **9**, keypad digits `1`–`9`; no system-added keypad prompt text.
- Twilio error **21220** on a call update = caller gone (not a failure).
- "Caller gone" sends: outbound row removed via `settleFailedOutgoingMessage`, **no** `message:failed` emit, **no** Error Log, no retry.
- Fallback when Default Reply missing/inactive: speak `Sorry, this number is not available right now.` then hang up.
- Calls run the workspace-wide `Workspace.defaultReply`, bypassing keywords, the default AI agent and `defaultReplyFrequency`.
- App code never imports `db` (invariant 9); new table gets an indexed `workspaceId` FK and purge coverage (invariant 24); `Record<ChannelType` cascade fixed everywhere (invariant 3); every user-facing string via `useTranslations()` in **all** 21 locale files (invariant 7); server logs via pino with `{ err: error }` (invariant 20); no dynamic `import()` in `integrations/*`/`packages/*`.
- Never run `db:migrate` without the user's explicit approval (AGENTS.md "Migration safety").
- Done gate for every task: the task's tests pass; at the end `pnpm lint`, `pnpm check-types`, `pnpm test` pass.

## Review Focus

1. **Twilio retries / duplicate webhooks** — Twilio may re-POST `voice` or `gather`; a duplicate must not start the Default Reply twice or enqueue the same answer twice → Task 9 test `duplicate voice webhook for same CallSid creates one session and one job`.
2. **Caller hangs up while a reply is queued or mid-update** — no error, no stuck session, transcript row removed → Task 8 test `21220 on update ends session and throws VoiceCallEndedError`, Task 10 test `VoiceCallEndedError settles silently`.
3. **Two calls from the same caller to the same number at once** — must not cross-wire: second call replaces the active index and the first call's later sends go nowhere wrong → Task 6 test `create replaces the active-call index; old callId no longer resolves`.
4. **Omnichannel Default Reply flow reaching a call** (images, buttons, Skip quick reply) — unsupported steps are skipped without failing the flow; a `Skip` quick reply still maps to a digit → Task 8 test `sendFlowStep with sendImage returns sentCount 0 and speaks nothing`.
5. **Frozen / deleted / blocked-owner workspace receiving a call** — rejected before any job → Task 9 test `frozen workspace returns <Reject/> and enqueues nothing`.

---

## File Structure

| Path | Responsibility |
|---|---|
| `packages/utils/src/channel.ts` (+ every `Record<ChannelType` site) | `voice` channel type + capabilities |
| `packages/database/src/partials/integration.ts` | `voice` integration type |
| `packages/database/src/schema/integration-voice.ts`, `relations/integration-voice.ts` | `IntegrationVoice` table |
| `packages/business/src/integration-voice/{service,schema,index}.ts` | connect / disconnect / lookups |
| `packages/redis/src/voice-call-session-store.ts` | atomic per-call state (shared by builder, integration, Plan 2 realtime) |
| `packages/flow-config/src/channel-rules/policies/voice.ts` (+ `define.ts`) | Voice flow policy + `quickReplyCount` limit |
| `packages/flow-config/src/steps/voice-hang-up.ts` | `voiceHangUp` step schema |
| `packages/sdk/src/lib/channel-error.ts`, `integration.ts` | `VoiceCallEndedError`; `ConversationHandlers.hangUpCall` |
| `integrations/voice/src/twilio/{api,signature,twiml}.ts` | Twilio REST client, signature check, TwiML builders |
| `integrations/voice/src/handlers/twilio-webhook.ts` | Twilio webhook state machine (voice/gather/next/silence/status) |
| `integrations/voice/src/handlers/message/{receive,deliver}.ts` | inbound payload → `ReceivedMessageResult`; outbound speak/queue |
| `integrations/voice/src/handlers/conversation/hang-up.ts` | hang-up handler |
| `integrations/voice/src/integration.ts` | `IntegrationDefinition` wiring |
| `apps/builder/src/app/integrations/voice/twilio/[inboxId]/[action]/route.ts` | public Twilio webhook route |
| `apps/worker/src/integration/handlers/voice-call-started.ts` | run Default Reply (no throttle) or fallback |
| `apps/worker/src/integration/routing.ts` | voice routing rule |
| `apps/worker/src/chat/handlers/{send-message,send-flow-step}.ts` | silent "caller gone" settle |
| `apps/builder/src/features/integration-voice/**` | connect UI, actions, private + public API |
| builder flow menus (`send-message/menu.tsx`, `perform-action/menu.tsx`, `nodes/editor.tsx`, `get-user-data/editor.tsx`, `steps/voice-hang-up/*`) | Voice-only authoring |
| `docs/voice.md`, `docs/failed-outgoing-messages.md` | docs |

---

### Task 1: `voice` channel type cascade

**Files:**
- Modify: `packages/utils/src/channel.ts:15-31,121` (`channelTypes`, `CHANNEL_CAPABILITIES`)
- Modify: `packages/database/src/partials/integration.ts` (`integrationTypes`, add `voice`)
- Modify: every hit of `rg -n "Record<\s*ChannelType" -U` (list in recon: `inbox_labels/index.ts:14`, `message-input.tsx:76`, `broadcast-target-card.tsx:328`, `use-broadcast-page-templates.ts:62`, `contact-detail.tsx:166`, `inbox-icon.tsx:57`, `backfill-connections/channel-fetchers.ts:338`, `inbox/connect-channel.ts:30`, `profile-refresh/rules.ts:52`, `translation/channel-limits.ts:13`, `inbox/utils.ts:117,199,221`, `catalog-sources.ts:167`, `broadcast/service.ts:3234`, `quick-reply-carrier.ts:34`, `refresh-channel-tokens.ts:19`, `channel-identity.ts:61`, `contact-inbox-identity.ts:47,114`, `inbox-image-support.ts:30`, `inbound-webhook-channel.ts:87`, `workspace-token-scopes.ts`), and `apps/worker/__tests__/channel-policy-contract.test.ts:66`
- Modify: `apps/builder/src/features/inboxes/provider/inbox-hook.ts:18` (`allInboxConfigs`), all `apps/builder/messages/*.json` (`fields.voice.label`)
- Test: `packages/utils/__tests__/channel-capabilities.test.ts` (create if absent)

**Interfaces:**
- Produces: `channelTypes.enum.voice`, `integrationTypes.enum.voice`, `CHANNEL_CAPABILITIES.voice = { creatable: true, manageable: true, requiresCredential: false, order: <last+1>, callable: false }`.

Values for the cascade (decided here, so later tasks don't guess): `inbox-icon` → lucide `PhoneIcon`, `defaultLabelKey: "fields.voice.label"`; channel windows / translation limits → same as `smtp` (no messaging window); image support → `false`; profile refresh → none; broadcasts/catalog/product sources → excluded (Voice is not a broadcast target); token-refresh → none; contact identity label → phone number; `allInboxConfigs.voice = { label: "Voice", value: "voice" }`. Flow policy entry is Task 2 (use a temporary `omnichannelFlowPolicy` reference is **not** allowed — do Task 2 in the same branch before running type checks).

- [ ] **Step 1:** Add a test asserting `channelTypes.options` contains `"voice"` and `CHANNEL_CAPABILITIES.voice.callable === false`.
- [ ] **Step 2:** Run `pnpm --filter @chatbotx.io/utils test` → FAIL.
- [ ] **Step 3:** Add `voice` to both enums and fill every `Record<ChannelType` with the values above; add i18n `fields.voice.label` ("Voice") to all locales.
- [ ] **Step 4:** Run `pnpm --filter @chatbotx.io/utils test` → PASS (type check runs after Task 2).
- [ ] **Step 5:** Commit `feat(voice): add voice channel type`.

### Task 2: Voice flow policy with quick-reply limit

**Files:**
- Create: `packages/flow-config/src/channel-rules/policies/voice.ts`
- Modify: `packages/flow-config/src/channel-rules/policies/define.ts:186-204` (add optional `limits.quickReplyCount?: number`), `policies/index.ts:17-30`
- Modify: `packages/flow-config/src/channel-rules/channel-step-refinement.ts:60` (enforce `quickReplyCount`)
- Test: `packages/flow-config/__tests__/voice-policy.test.ts`; update `channel-policies.test.ts` MEDIA_SUPPORT table with `voice`

**Interfaces:**
- Produces: `voiceFlowPolicy`; `CHANNEL_FLOW_POLICIES.voice`; `getQuickReplyCountLimit(policy: ChannelFlowPolicy): number` exported from `define.ts` (returns `policy.limits.quickReplyCount ?? MAX_QUICK_REPLIES`).

`voiceFlowPolicy = defineChannelFlowPolicy({ limits: { buttonCount: 0, cardButtonCount: 0, buttonLabel: 20, text: 1000, quickReplyCount: 9 }, supported: [stepTypes.enum.sendQuickReply], noButtons: [stepTypes.enum.sendText] })`. (`cardButtonCount: 0` must satisfy the `CARD_BUTTON_MAX` check.)

- [ ] **Step 1: Write failing tests**

```ts
test("voice supports sendText without buttons and rejects sendImage", () => {
  expect(CHANNEL_FLOW_POLICIES.voice.steps.sendText).toBe(stepSupport.noButtons)
  expect(CHANNEL_FLOW_POLICIES.voice.steps.sendImage).toBe(stepSupport.unsupported)
})
test("publish rejects a voice sendMessage node with 10 quick replies", () => {
  // build a flow with chooseChannel=voice and a sendText node carrying 10 quick replies
  expect(refine(flow).issues).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/at most 9 quick replies/) }))
})
test("publish accepts 9 quick replies on voice and 10 on messenger", ...)
```

- [ ] **Step 2:** `pnpm --filter @chatbotx.io/flow-config test voice-policy` → FAIL.
- [ ] **Step 3:** Implement policy, `getQuickReplyCountLimit`, and the refinement issue `The voice channel allows at most ${limit} quick replies`.
- [ ] **Step 4:** Tests PASS; `pnpm --filter @chatbotx.io/flow-config check-types` PASS; then `pnpm check-types` (validates Task 1 cascade).
- [ ] **Step 5:** Commit `feat(voice): add voice flow policy and quick-reply limit`.

### Task 3: `voiceHangUp` step (flow-config + worker + builder step trio)

Read `.agents/skills/flow-step-development/SKILL.md` first.

**Files:**
- Create: `packages/flow-config/src/steps/voice-hang-up.ts` (mirror `disable-bot.ts`: `id`, `stepType` only)
- Modify: `steps/step-action.ts:3` (enum), `channel-rules/policies/define.ts:18` (`voiceHangUp: "worker"`), `src/index.ts` (export), `src/shared.ts` (new `voiceSteps` group spread into `actionSteps`)
- Modify: `apps/worker/src/integration/handlers/flow-utils.ts:95` (`voiceHangUp: false`), `handlers/step.ts:476` (`[stepTypes.enum.voiceHangUp]: stepVoiceHangUp`), `handlers/step-handlers.ts` (handler)
- Modify: `packages/sdk/src/lib/integration.ts:279` (`ConversationHandlers.hangUpCall`)
- Create: `apps/builder/src/features/flows/react-flow/steps/voice-hang-up/{index.ts,viewer.tsx,editor.tsx}` (mirror `disable-messenger-composer/`); register in `steps/index.tsx:111` `allSteps`
- i18n: `flows.actions.voice` ("Voice"), `flows.actions.voiceHangUp` ("Hang up") in all locales
- Test: `packages/flow-config/__tests__/voice-hang-up-step.test.ts`, `apps/worker/__tests__/voice-hang-up-step.test.ts` (model: `mark-conversation-read-state-steps.test.ts`)

**Interfaces:**
- Produces: `voiceHangUpStepSchema`, `voiceHangUpStepDefaultFn(): VoiceHangUpStepSchema`, `type VoiceHangUpStepSchema`.
- Produces: `ConversationHandlers.hangUpCall: Handler<{ ctx: Context<IAuth>; data: { contact: OutgoingContact } }, void>`.
- Produces: `stepVoiceHangUp(props: ExecuteStepProps<VoiceHangUpStepSchema>): Promise<void>` — if `contactInbox.channel !== "voice"` return; else `resolveIntegrationContextFromContactInbox` + `runChannelHandler("conversation", "hangUpCall", { ctx, data: { contact } })`, errors logged `logger.warn({ err: error }, ...)` and swallowed.

- [ ] **Step 1:** Tests: schema parses `{ id, stepType: "voiceHangUp" }`; `stepExecutionKinds.voiceHangUp === "worker"`; worker: messenger contactInbox → `runChannelHandler` not called; voice contactInbox → called once with `("conversation","hangUpCall", …)`.
- [ ] **Step 2:** Run both test files → FAIL.
- [ ] **Step 3:** Implement and register in every map listed above.
- [ ] **Step 4:** Tests PASS; `pnpm --filter @chatbotx.io/flow-config check-types && pnpm --filter worker check-types` PASS.
- [ ] **Step 5:** Commit `feat(voice): add hang up flow step`.

### Task 4: Voice-only authoring in the flow builder

**Files:**
- Modify: `apps/builder/src/features/flows/react-flow/nodes/send-message/menu.tsx` (`sendMessageEditorMenus`, `ALL_MENU_ITEMS.actions`, `sendMessageEditorMenusWithButton`)
- Modify: `apps/builder/src/features/flows/react-flow/nodes/perform-action/menu.tsx:368` (`performActionMenus(t, channel?)`)
- Modify: `apps/builder/src/features/flows/react-flow/nodes/editor.tsx:148` (limit from policy)
- Modify: `apps/builder/src/features/flows/react-flow/steps/get-user-data/editor.tsx:149` (hide skip field for voice)
- Test: `send-message/__tests__/menu.test.ts`, `perform-action/__tests__/menu.test.ts`

**Interfaces:**
- Consumes: `channelTypes.enum.voice` (T1), `getQuickReplyCountLimit` (T2), `stepTypes.enum.voiceHangUp` (T3).
- Produces: `performActionMenus(t: TranslationFn, channel?: ChannelType | null): MenuItem[]`; exported `VOICE_MENU_ORDER = ["sendText", "getUserData", "actions"] as const`; exported `VOICE_ACTION_GROUP_LABEL_KEYS` (allowlist).

Decisions:
- Voice: menu order = `VOICE_MENU_ORDER` (no `typing`, no WhatsApp extras). `getUserData` item gets `props: { skipButtonLabel: "" }` so new Voice steps have no Skip quick reply.
- `performActionMenus(t, "voice")` returns only the groups whose label keys are in `VOICE_ACTION_GROUP_LABEL_KEYS = ["flows.actions.inboxActions","flows.actions.contactActions","flows.actions.sequenceActions","flows.actions.emailActions","fields.googleSheets.label","flows.actions.flowActions","flows.actions.tools","flows.actions.triggers","flows.actions.moreOptions"]` plus provider menus, plus a new group `{ label: t("flows.actions.voice"), icon: PhoneIcon, stepType: null, children: [{ label: t("flows.actions.voiceHangUp"), icon: PhoneOffIcon, stepType: stepTypes.enum.voiceHangUp }] }`. Any other channel: unchanged list and **no** Voice group.
- Quick reply "Add" button limit = `getQuickReplyCountLimit(getChannelFlowPolicy(channel) ?? CHANNEL_FLOW_POLICIES.omnichannel)`.
- Get User Data editor: when the node's channel is voice, hide `skipButtonLabel` input and show hint `flows.getUserData.voiceHint` ("Callers answer by speaking or by keypad ending with #. Email and links are often misheard.").

- [ ] **Step 1: Failing tests**

```ts
test("voice send-message menu offers only sendText, getUserData, actions", () => {
  const keys = sendMessageEditorMenus(t, menuData("voice")).map((i) => i.label)
  expect(keys).toEqual(["flows.actions.sendText", "flows.actions.getUserData", "flows.actions.actions"])
})
test("voice actions include Voice → Hang up and exclude Messenger", () => {
  const groups = performActionMenus(t, "voice")
  expect(groups.find((g) => g.label === "flows.actions.voice")?.children).toContainEqual(expect.objectContaining({ stepType: "voiceHangUp" }))
  expect(groups.some((g) => g.label === "flows.actions.messenger")).toBe(false)
})
test("messenger actions have no Voice group", () => {
  expect(performActionMenus(t, "messenger").some((g) => g.label === "flows.actions.voice")).toBe(false)
})
```

- [ ] **Step 2:** `pnpm --filter builder test menu` → FAIL.
- [ ] **Step 3:** Implement as decided; add i18n keys to all locales.
- [ ] **Step 4:** Tests PASS; `pnpm --filter builder i18n:check` PASS.
- [ ] **Step 5:** Commit `feat(voice): restrict flow builder menus for voice`.

### Task 5: `IntegrationVoice` table + business service

Read `.agents/skills/drizzle-database/SKILL.md`, `business-data-access`, `workspace-purge` first.

**Files:**
- Create: `packages/database/src/schema/integration-voice.ts`, `packages/database/src/relations/integration-voice.ts`
- Modify: `schema/index.ts`, `relations/index.ts` (import **and** spread), `packages/database/src/types.ts` (`IntegrationVoiceModel`, `integrationVoice?` on inbox type), purge coverage per `workspace-purge` skill
- Create: `packages/business/src/integration-voice/{service.ts,schema.ts,index.ts}`; export from `packages/business/src/index.ts`
- Modify: `packages/business/src/connection/store-bindings-channels.ts:348` (`voice` binding)
- Migration: `pnpm --filter @chatbotx.io/database make:migration add_integration_voice` — inspect and trim per memory "make:migration re-emits already-applied tables"; **do not run `db:migrate`** until the user approves
- Test: `packages/business/__tests__/integration-voice-service.test.ts`

**Interfaces:**
- Produces table `IntegrationVoice`: `...sharedColumns`, `auth jsonb not null` (`{ authType: "custom", provider: "twilio", accountSid: string, authTokenEncrypted: string }` via `encryptUtils.encryptText`), `name text not null`, `provider text not null` (`'twilio' | 'audiocodes'`), `phoneNumber text not null` (E.164), `providerNumberId text null` (Twilio `PN…`), `previousVoiceConfig jsonb null` (`{ voiceUrl, voiceMethod, statusCallback, statusCallbackMethod, voiceApplicationSid }`), `workspaceId` FK cascade + btree index, `inboxId` FK cascade unique. Unique `IntegrationVoice_phoneNumber_key`.
- Produces `voiceIntegrationService`:
  - `connectTwilioNumbers(input: { workspaceId: string; ownerId: string; createdBy: string; accountSid: string; authToken: string; numbers: Array<{ sid: string; phoneNumber: string; friendlyName: string; previousVoiceConfig: TwilioPreviousVoiceConfig }>; onNumberConnected: (ctx: { integrationId: string; inboxId: string; numberSid: string }) => Promise<void> }): Promise<Array<{ phoneNumber: string; status: "connected" | "duplicated" | "failed"; inboxId?: string; error?: string }>>` — per number: own transaction, `inboxService.create({ channel: "voice", sourceId: phoneNumber })` (channel quota applies; do **not** pass `skipQuota`), `upsertConnectionRow` with `CONNECTION_STORE_BINDINGS.voice`, then `onNumberConnected`.
  - `findByInboxId(props: { inboxId: string }): Promise<IntegrationVoiceModel | null>`
  - `findByInboxIdForWorkspace(props: { inboxId: string; workspaceId: string })`
  - `listByWorkspace(where: { workspaceId: string }): Promise<IntegrationVoiceModel[]>`
  - `decryptTwilioAuthToken(row: IntegrationVoiceModel): string`
  - `disconnect(input: { workspaceId: string; id: string; inboxId: string; ownerId: string; tx?: DatabaseClient }): Promise<void>` (mirrors Telegram's).

- [ ] **Step 1:** Failing tests: connect two numbers → two inboxes with `channel: "voice"` and stored `authTokenEncrypted !== authToken`; same number again → `duplicated`; `decryptTwilioAuthToken` round-trips.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement schema, relations, service, binding (`identityColumn: "phoneNumber"`, `duplicateConstraint: "IntegrationVoice_phoneNumber_key"`, `onDisconnect: "keep_row"`). **Step 4:** Tests PASS; `pnpm --filter @chatbotx.io/database db:check-drift` PASS; show the migration SQL to the user. **Step 5:** Commit `feat(voice): add IntegrationVoice table and service`.

### Task 6: Voice call session store (Redis)

Read `.agents/skills/reliability-concurrency/SKILL.md` first.

**Files:**
- Create: `packages/redis/src/voice-call-session-store.ts`; export from `packages/redis/src/index.ts`
- Test: `packages/redis/__tests__/voice-call-session-store.test.ts` (mocked client, unit) and `packages/redis/__tests__/integration/voice-call-session-store.test.ts` (real Redis, pattern of `integration/leaderboard-store.test.ts` + `redis-url.ts`)

**Interfaces (Produces — used by Tasks 8, 9 and Plan 2):**

```ts
export type VoiceProvider = "twilio" | "audiocodes"
export type VoiceQueueItem = { kind: "say"; text: string; digitMap: Record<string, string> } | { kind: "hangup" }
export type VoiceCallSession = {
  provider: VoiceProvider; callId: string; workspaceId: string; inboxId: string; contactSourceId: string
  conversationId: string | null; playing: boolean; queue: VoiceQueueItem[]; digitMap: Record<string, string>
  startedAt: number; lastOutgoingAt: number; lastInterruptAt: number; pendingSince: number | null
}
export const voiceCallSessionStoreFactory: (getRedisClient: () => Promise<Redis>) => {
  create(s: Pick<VoiceCallSession, "provider" | "callId" | "workspaceId" | "inboxId" | "contactSourceId">): Promise<"created" | "exists">
  get(callId: string): Promise<VoiceCallSession | null>
  findActiveCallId(inboxId: string, contactSourceId: string): Promise<string | null>
  deliver(callId: string, item: VoiceQueueItem, conversationId: string | null): Promise<"play" | "queued" | "missing">
  takeNext(callId: string): Promise<{ items: VoiceQueueItem[]; done: boolean } | null>
  markInterrupted(callId: string, at: number): Promise<void>
  setPending(callId: string, since: number | null): Promise<void>
  end(callId: string): Promise<void>
}
export const voiceCallSessionStore: ReturnType<typeof voiceCallSessionStoreFactory> // bound to cacheConnections.useExisting
```

Semantics (each method one Lua script, keys `voice:call:{callId}` JSON + `voice:active:{inboxId}:{contactSourceId}` → callId, TTL 3600 s refreshed on every write):
- `create`: NX on the call key (`"exists"` on duplicate webhook); always (re)points the active index to this callId.
- `deliver`: missing → `"missing"`; not playing → set `playing=true`, `digitMap=item.digitMap` (or `{}` for hangup), `lastOutgoingAt=now` → `"play"`; playing → append → `"queued"`. Stores `conversationId` when non-null.
- `takeNext`: queue empty → `playing=false`, return `{ items: [], done: true }`; else pop items up to and including the first `hangup`, `playing=true`, `digitMap` = last say's digitMap, return `{ items, done: false }`.
- `end`: delete call key; delete index only if it still points to this callId.

- [ ] **Step 1: Failing tests** (integration, real Redis)

```ts
test("concurrent deliver on idle call yields exactly one play", async () => {
  await store.create(base)
  const r = await Promise.all([store.deliver("CA1", say("a"), null), store.deliver("CA1", say("b"), null)])
  expect(r.sort()).toEqual(["play", "queued"])
})
test("takeNext stops after hangup marker", async () => { /* queue: say b, hangup, say c → items [say b, hangup] */ })
test("create replaces the active-call index; old callId no longer resolves", async () => {
  await store.create({ ...base, callId: "CA1" }); await store.create({ ...base, callId: "CA2" })
  expect(await store.findActiveCallId("in1", "+15550001")).toBe("CA2")
  await store.end("CA1"); expect(await store.findActiveCallId("in1", "+15550001")).toBe("CA2")
})
test("duplicate create returns exists", ...)
```

- [ ] **Step 2:** `pnpm --filter @chatbotx.io/redis test voice-call-session-store` → FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(voice): add redis call session store`.

### Task 7: `integrations/voice` package skeleton + Twilio primitives

Read `.agents/skills/integration-channel/SKILL.md` (phase 1). Create the package by copying `integrations/telegram` structure (package.json, tsconfig, tsdown config, `vitest.config.ts` = `export { default } from "@chatbotx.io/vitest-config/node"`), then delete Telegram code. Link with `CI=true pnpm install --no-frozen-lockfile` (invariant 5).

**Files:**
- Create: `integrations/voice/src/twilio/api.ts`, `src/twilio/signature.ts`, `src/twilio/twiml.ts`, `src/constants.ts`
- Test: `integrations/voice/__tests__/twilio-signature.test.ts`, `twiml.test.ts`, `twilio-api.test.ts` (msw, `mswSetupFiles`)

**Interfaces (Produces):**

```ts
// api.ts — all use Basic auth accountSid:authToken against https://api.twilio.com/2010-04-01
export type TwilioCreds = { accountSid: string; authToken: string }
export type TwilioIncomingNumber = { sid: string; phoneNumber: string; friendlyName: string; voiceCapable: boolean;
  voiceUrl: string | null; voiceMethod: string | null; statusCallback: string | null; statusCallbackMethod: string | null;
  voiceApplicationSid: string | null; trunkSid: string | null }
export function fetchTwilioAccount(c: TwilioCreds): Promise<{ sid: string; friendlyName: string; status: string }>   // 401 → TwilioAuthError
export function listTwilioIncomingNumbers(c: TwilioCreds): Promise<TwilioIncomingNumber[]>                          // follows next_page_uri
export function configureTwilioNumber(c: TwilioCreds, numberSid: string, cfg: { voiceUrl: string; statusCallback: string }): Promise<void> // also VoiceApplicationSid=""
export function restoreTwilioNumber(c: TwilioCreds, numberSid: string, prev: TwilioPreviousVoiceConfig | null): Promise<void>
export function updateTwilioCall(c: TwilioCreds, callSid: string, update: { twiml: string } | { status: "completed" }): Promise<"ok" | "callEnded"> // 21220 → "callEnded"
// signature.ts
export function isValidTwilioSignature(p: { authToken: string; url: string; params: Record<string, string>; signature: string | null }): boolean
// twiml.ts — every text XML-escaped; language="en-US" on Gather and Say
export function listenTwiml(p: { gatherUrl: string; silenceUrl: string; mode: "quickReply" | "keypadAnswer" | "speech" }): string
export function speakTwiml(p: { texts: string[]; gatherUrl: string; nextUrl: string }): string
export function hangupTwiml(p?: { text?: string }): string
export function rejectTwiml(): string
```

TwiML shapes are fixed by spec §6.3: listen = `<Gather input="dtmf speech" speechTimeout="auto" language="en-US" finishOnKey="#" timeout="5" action=gatherUrl>` + `numDigits="1"` only in `quickReply` mode + `<Pause length="10"/></Gather><Redirect method="POST">silenceUrl</Redirect>`; speak = `<Gather input="dtmf" numDigits="1" timeout="1" action=gatherUrl>` wrapping the `<Say language="en-US">` elements, then `<Redirect method="POST">nextUrl</Redirect>`.

- [ ] **Step 1: Failing tests** — signature: the POC algorithm (HMAC-SHA1 base64 over `url + sorted(k+v)`), known vector; wrong token → false; null → false. TwiML: `speakTwiml({texts:["a<b"]})` contains `a&lt;b` and `<Redirect method="POST">…/next`; quickReply listen has `numDigits="1"`, keypadAnswer does not. API: 21220 response → `"callEnded"`; 401 → throws `TwilioAuthError`; pagination follows `next_page_uri`.
- [ ] **Step 2:** `pnpm --filter @chatbotx.io/integration-voice test` → FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(voice): add twilio api, signature and twiml helpers`.

### Task 8: Voice integration — receive, deliver, hang up, wiring, registries

**Files:**
- Create: `integrations/voice/src/handlers/message/receive.ts`, `src/handlers/message/deliver.ts`, `src/handlers/conversation/hang-up.ts`, `src/integration.ts`, `src/schema.ts`, `src/index.ts`
- Modify: `packages/sdk/src/lib/channel-error.ts` (add `VoiceCallEndedError extends ChannelError`, `isRetryable = false`, exported `isVoiceCallEndedError(e: unknown): e is VoiceCallEndedError`)
- Modify: `packages/channel-registry/src/registry.ts` (import, `voice: integrationVoice`, switch case `voice` → `modelName: "IntegrationVoice"`, `columnName: "inboxId"`, `integrationTableByChannel.voice`), `packages/connections/src/registry.ts` (`voice: fromIntegration(integrationVoice, "voice")`), `apps/builder/package.json`, `apps/worker/package.json`
- Test: `integrations/voice/__tests__/receive.test.ts`, `deliver.test.ts`, `hang-up.test.ts`; `packages/channel-registry/__tests__/registry.test.ts` passes with voice

**Interfaces:**
- Consumes: T6 store, T7 Twilio helpers, T3 `hangUpCall` type.
- Produces inbound payload contract (enqueued by Task 9, parsed here):

```ts
export type VoiceInboundPayload =
  | { kind: "callStarted"; provider: VoiceProvider; callId: string; from: string | null; to: string }
  | { kind: "speech"; provider: VoiceProvider; callId: string; from: string | null; text: string; confidence: number }
  | { kind: "digits"; provider: VoiceProvider; callId: string; from: string | null; digits: string; quickReplyPostback: string | null }
export function voiceContactSourceId(p: { from: string | null; callId: string }): string // E.164 from, else `anonymous:${callId}`
```

- `receiveMessage`: `contact = { sourceId: voiceContactSourceId(p), phoneNumber: from ?? undefined }`; `callStarted` → `message: { sourceId: \`${callId}:start\`, messageType: incoming, contentType: text, text: "Incoming call" }`, `quickReplyAction: null`; `speech` → text message (`sourceId: \`${callId}:${sha1(text+ts)}\``); `digits` with postback → `quickReplyAction: postback`, message text `digits`; `digits` without postback → text message with the digits.
- `deliver(ctx, { contact, conversationId, texts: string[], quickReplies?: MessageButtonTemplate[] | 'hangup' })` → `findActiveCallId(inboxId, contact.sourceId)`; none → throw `VoiceCallEndedError`; `digitMap` = `quickReplies.slice(0, 9)` → `{ "1": qr[0].postback, … }` (postback-less buttons skipped); `store.deliver` → `"play"` → `updateTwilioCall(creds, callId, { twiml: speakTwiml(...) })`, `"callEnded"` → `store.end` + throw `VoiceCallEndedError`; `"queued"` → nothing; `"missing"` → throw `VoiceCallEndedError`. Returns `{ messageIds: [\`${callId}:${message.id}\`], sentCount: 1 }`.
- `sendMessage` = deliver with `message.text`; `sendFlowStep`: `sendText` / `sendQuickReply` → deliver with `step.text` + `data.quickReplies`; any other `stepType` → `logger.debug` and return `{ messageIds: [], sentCount: 0 }`.
- `hangUpCall` → `store.deliver(callId, { kind: "hangup" })`; `"play"` → `updateTwilioCall(..., { twiml: hangupTwiml() })`; missing call → return silently.
- `ctx` must expose the inbox id and decrypted Twilio creds: integration `config`/auth resolution uses `voiceIntegrationService.findByInboxId` + `decryptTwilioAuthToken` (wire through `getIntegrationFromIntegrationIdentifier` auth like Telegram's `secretText`).
- `handleRequest` is implemented in Task 9.

- [ ] **Step 1: Failing tests** (mock store + msw Twilio):
  - `receive: anonymous caller gets anonymous:{callId} sourceId`
  - `receive: digits with postback set quickReplyAction`
  - `deliver: idle call → one calls.update with speakTwiml containing the text`
  - `deliver: playing call → queued, no Twilio request`
  - `deliver: 10 quick replies → digitMap has keys 1..9 only`
  - `21220 on update ends session and throws VoiceCallEndedError`
  - `sendFlowStep with sendImage returns sentCount 0 and speaks nothing`
  - `hangUpCall while playing queues a hangup item`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement + registries. **Step 4:** PASS; `pnpm --filter @chatbotx.io/channel-registry test` PASS. **Step 5:** Commit `feat(voice): add voice integration handlers`.

### Task 9: Twilio webhook state machine + builder route

**Files:**
- Create: `integrations/voice/src/handlers/twilio-webhook.ts`; wire into `integration.ts` `handleRequest`
- Create: `apps/builder/src/app/integrations/voice/twilio/[inboxId]/[action]/route.ts`
- Test: `integrations/voice/__tests__/twilio-webhook.test.ts`, `apps/builder/__tests__/voice-twilio-route.test.ts` (style: `channels-instagram-routes.test.ts`, `// @vitest-environment node`)

**Interfaces:**
- Consumes: T5 service, T6 store, T7 helpers, T8 payload contract.
- Produces `handleTwilioWebhook(p: { action: "voice" | "gather" | "next" | "silence" | "status"; params: Record<string,string>; signature: string | null; config: VoiceTwilioConfig; queue: ContextQueue; now: number; loadPendingChallenge: (conversationId: string) => Promise<boolean> }): Promise<string>` returning TwiML (`""` for status).
- `type VoiceTwilioConfig = { inboxId: string; workspaceId: string; authToken: string; urlFor: (action: string) => string }` — `urlFor` = `buildBrokerCallbackUrl(\`/integrations/voice/twilio/${inboxId}/${action}\`)`; the same function builds the URL used for signature validation and the URLs inside TwiML.

Behaviour per action (all start with `isValidTwilioSignature` over `urlFor(action)`; invalid → throw `TwilioSignatureError`, route maps to 403):
- `voice`: `store.create` → `"exists"` returns listen TwiML without enqueueing; otherwise `queue.add("voiceCallStarted", { type: "voiceCallStarted", data: { integrationType: "voice", integrationIdentifier: inboxId, payload: callStarted } })`, return `listenTwiml(mode "speech")`.
- `gather`: `Digits` → map single digit via `session.digitMap`; mapped → `digits` payload with postback; unmapped single digit while `digitMap` non-empty → ignore; else digits payload without postback. `SpeechResult` → drop if `Confidence === "0"` and `now - lastInterruptAt < 2000`, else `speech` payload. Enqueue as `incomingMessage`. Then `store.setPending(callId, null)` and return listen TwiML (mode from current state).
- `next`: `takeNext` → items → `speakTwiml` (if a `hangup` item is last, return `hangupTwiml()` after the says); `done` → listen TwiML.
- `silence`: pending = `digitMap` non-empty OR `loadPendingChallenge(conversationId)`; pending: set `pendingSince` if null, hang up when `now - pendingSince >= 60_000` else listen; not pending: hang up when `!playing && queue empty && now - lastOutgoingAt >= 10_000` else listen.
- `status` (`completed|failed|busy|no-answer|canceled`): `store.end`.
- Listen mode: `quickReply` if `digitMap` non-empty; `keypadAnswer` if a step challenge is pending; else `speech`.
- `deliver` (T8) must call `store.markInterrupted(callId, now)` when it pushes an update while `playing === false` (it interrupts a listen).

Route: resolve `voiceIntegrationService.findByInboxId`; missing → 404; `resolveWorkspaceFreezeReasonById(workspaceId)` non-null → `rejectTwiml()`; parse `application/x-www-form-urlencoded`; call `integration.handleRequest`; respond `Content-Type: text/xml`. `loadPendingChallenge` uses a business-service read of `conversation.additionalAttributes.challenge?.type === "step"` (add `conversationService.hasPendingStepChallenge({ conversationId, workspaceId })` if no equivalent exists). `/integrations` is already in `PUBLIC_ROUTES`.

- [ ] **Step 1: Failing tests:**
  - `duplicate voice webhook for same CallSid creates one session and one job`
  - `invalid signature → 403`
  - `frozen workspace returns <Reject/> and enqueues nothing`
  - `gather digit 2 with digitMap {1:a,2:b} enqueues digits payload with postback b`
  - `spurious speech within 2s of interrupt is dropped`
  - `next with [say x, hangup] returns Say x then Hangup`
  - `silence: idle 10s → Hangup; idle 9s → listen; pending step challenge 59s → listen, 60s → Hangup`
  - `status completed ends the session`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(voice): add twilio webhook handling`.

### Task 10: Worker — call start, routing, silent "caller gone"

Read `.agents/skills/worker-development/SKILL.md`.

**Files:**
- Modify: `packages/worker-config/src/queues/integration/index.ts:49` (`IntegrationJobAction.voiceCallStarted`, type `IntegrationJobVoiceCallStarted` with the `incomingMessage` data shape, add to `IntegrationJobData` union)
- Create: `apps/worker/src/integration/handlers/voice-call-started.ts`; register in `apps/worker/src/integration/worker.ts` switch
- Modify: `apps/worker/src/integration/routing.ts:34-68` (add `channel?: string` prop), `handlers/incoming-message.ts:98` (pass `channel: inboxChannel`)
- Modify: `apps/worker/src/chat/handlers/send-message.ts` (catch ~627) and `send-flow-step.ts` (catch ~1198)
- Test: `apps/worker/__tests__/voice-call-started.test.ts`, `voice-routing.test.ts`, `voice-caller-gone.test.ts`

**Interfaces:**
- Consumes: `isVoiceCallEndedError` (T8), `voiceCallSessionStore` (T6).
- Produces `processVoiceCallStarted(data: IntegrationJobVoiceCallStarted["data"]): Promise<void>`:
  1. `receiveMessage(data)` (contact/contactInbox/conversation + "Incoming call" transcript row).
  2. Load workspace; flow = `flowService.findBy({ workspaceId, id: workspace.defaultReply })`; if `flow?.active && flow.currentVersionId` → enqueue `IntegrationJobAction.sendFlow` with exactly default-reply.ts:83's data (`startedByContactMessage: true`, `origin: webhookChannelOrigin()`), **no** throttle call, jobId `voice-call-started-${callId}`.
  3. Else → `runChannelHandler("message","sendMessage", fallback text)` then `runChannelHandler("conversation","hangUpCall")`.
- Routing rule: `channel === "voice"` → pending `challenge.type === "step"` → `challenge`; anything else → `none` (no `automatedResponse`, no `handoffReentry`, no quick-reply retry challenge).
- Caller gone: in both catch blocks, **before** `emit("message:failed")`: `if (isVoiceCallEndedError(error)) { await settleFailedOutgoingMessage({ ..., willRetry: false }); return { messageIds: [], sentCount: 0 } }` (send-flow-step: return without the fallback analytics).

- [ ] **Step 1: Failing tests:**
  - `call start enqueues sendFlow for workspace.defaultReply without consulting the throttle` (spy `defaultReplyThrottleService.tryAcquire` not called)
  - `call start with inactive default reply speaks fallback and hangs up`
  - `voice text without step challenge routes to none`; `voice text with step challenge routes to challenge`; `voice text with quickReply challenge routes to none`; `messenger text unchanged → automatedResponse`
  - `VoiceCallEndedError settles silently` (no `message:failed` emit; `settleFailedOutgoingMessage` called once)
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; `pnpm --filter worker check-types`. **Step 5:** Commit `feat(voice): run default reply on calls and settle hung-up sends`.

### Task 11: Reject sends into Voice conversations (API + composer)

**Files:**
- Modify: `packages/business/src/message/create-outgoing.ts:~440` (beside `assertChannelAcceptsImages`), `packages/business/src/errors.ts` (`VoiceSendNotSupportedError`, code `VOICE_SEND_NOT_SUPPORTED`)
- Modify: `apps/builder/src/lib/orpc/orpc-error-helper.ts` (`voiceSendNotSupported = { message: "Messages can't be sent into a voice call", status: 422 }`), `apps/builder/src/features/messages/api/public.ts:263` and `contacts/api/public/messages.ts` `.errors`
- Modify: `apps/builder/src/features/messages/components/message-input.tsx` (disabled state + i18n `messages.voiceComposerDisabled`)
- Test: `packages/business/__tests__/create-outgoing-voice.test.ts`

- [ ] **Step 1:** Failing test: `createOutgoing` with `contactInbox.channel === "voice"` and `sendFrom: "api"` throws `VoiceSendNotSupportedError` and creates no row. Bot sends from the worker do not go through `createOutgoing` — assert a worker flow send is unaffected by checking the guard is only in this function.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(voice): reject manual and api sends into voice calls`.

### Task 12: Twilio connect — private API, actions, UI, settings page, public API

Read `builder-ui-i18n`, `feature-scaffold`, `orpc-api` skills. Public API before UI (invariant 23).

**Files:**
- Create: `apps/builder/src/features/integration-voice/{schema/request.ts, lib/connect-twilio.ts, api/public.ts, api/private.ts, api/index.ts, actions/connect-twilio.action.ts, actions/disconnect.action.ts, components/voice-connect.tsx, components/twilio-connect-form.tsx, components/voice-disconnect.tsx, queries/index.ts, voice-manage.tsx}`
- Create: `apps/builder/src/app/space/[workspaceId]/(settings)/settings/channels/voice/page.tsx` (mirror telegram page incl. `requireVisibleChannel(workspaceId,"voice")`)
- Modify: `apps/builder/src/app/(no-sidebar)/channels/create/page.tsx:85` (Voice entry), `apps/builder/src/routers/public.ts` (`voiceChannels: voicePublicRouter`), `apps/builder/src/routers/index.ts` (private, lazy), `apps/builder/__tests__/api-parity-manifest.json`
- Test: `apps/builder/__tests__/voice-public-api.test.ts`, `features/integration-voice/actions/__tests__/connect-twilio.action.test.ts`

**Interfaces:**
- Produces `listTwilioNumbersForConnect(input: { accountSid: string; authToken: string; workspaceId: string }): Promise<Array<TwilioIncomingNumber & { connectedInboxId: string | null; inUseBy: string | null }>>` (`inUseBy` = existing voiceUrl/app/trunk description, null if none) and `connectTwilio(input: { workspaceId: string; user: UserModel; accountSid: string; authToken: string; numberSids: string[] })` in `lib/connect-twilio.ts` — both UI action and public API call these.
  - `connectTwilio`: re-list numbers, keep requested voice-capable ones, `voiceIntegrationService.connectTwilioNumbers` with `onNumberConnected` → `configureTwilioNumber(creds, sid, { voiceUrl: urlFor("voice"), statusCallback: urlFor("status") })`; `userService.recordConnectionAuthorization({ provider: "voice", phase: "credentialsValidated", … })`; audit `connect`.
  - Disconnect: `restoreTwilioNumber(creds, providerNumberId, previousVoiceConfig)` (failure logged `warn`, does not block), then `voiceIntegrationService.disconnect`.
- Public procedures (`workspaceTokenAuthAPIForScope("channels")`, tag `Channels`):
  - `voiceChannels.listTwilioNumbers` — `POST /v1/voice-channels/twilio/numbers` `{ accountSid, authToken }`
  - `voiceChannels.connectTwilio` — `POST /v1/voice-channels/twilio` `{ accountSid, authToken, numberSids: string[] (min 1) }` → per-number results
  - `voiceChannels.list` — `GET /v1/voice-channels`
  - `voiceChannels.disconnect` — `DELETE /v1/voice-channels/{id}`
- UI (`twilio-connect-form.tsx`): fields Account SID + Auth Token (`InputField`, password type); "Load numbers" button (disabled until both filled) calls private `voice.listTwilioNumbers`; checkbox list with `inUseBy` warning text `channels.voice.inUseWarning` ("Currently used by {url}. Connecting replaces it; disconnecting restores it."), already-connected rows disabled; **Connect button disabled until ≥1 number selected**; per-number result rows; invalidates inboxes (invariant 21). Connect screen shows note `channels.voice.defaultReplyNote` ("Calls run your Default Reply flow (Settings → General). Build it with the Voice channel."). All strings in all locales.

- [ ] **Step 1:** Failing tests: public `connectTwilio` with 2 sids → calls `configureTwilioNumber` twice with URLs ending `/integrations/voice/twilio/{inboxId}/voice` and `/status`; invalid creds → 422 typed error `TWILIO_AUTH_FAILED`; `listTwilioNumbers` marks a number with a voiceUrl as `inUseBy`; disconnect restores previous config.
- [ ] **Step 2:** FAIL. **Step 3:** Implement API → lib → actions → UI → pages. **Step 4:** PASS; `pnpm --filter builder i18n:check`; `pnpm --filter builder check-types`. **Step 5:** Commit `feat(voice): add twilio connect flow, api and settings page`.

### Task 13: Docs, CLI/MCP, invariant check

**Files:**
- Create: `docs/voice.md` (call lifecycle, Twilio setup, Default Reply sharing, silence rule, caller-gone semantics, ops: Redis keys `voice:call:*`/`voice:active:*`)
- Modify: `docs/failed-outgoing-messages.md` (new "caller gone (voice)" row), `AGENTS.md` docs list (one line pointing at `docs/voice.md`)
- Run the `cli-mcp-docs` skill for the four `voiceChannels.*` procedures.

- [ ] **Step 1:** Write docs. **Step 2:** Run `cli-mcp-docs` checklist; fix any CLI command-name collision. **Step 3:** Dispatch `invariant-guard` agent on the branch; fix findings. **Step 4:** `pnpm lint && pnpm check-types && pnpm test` → all PASS. **Step 5:** Commit `docs(voice): document voice channel`.

### Task 14: Manual end-to-end verification (real Twilio number)

- [ ] **Step 1:** With the user's approval: apply the migration (`pnpm --filter @chatbotx.io/database db:migrate`), run builder + worker locally behind a public tunnel (`buildBrokerCallbackUrl` host must be the tunnel).
- [ ] **Step 2:** Build a Default Reply flow: Choose Channel = Voice → Send Text "Press 1 for hours, press 2 to leave your name" with 2 quick replies → branch 1: Send Text + Hang up; branch 2: Get User Data (text) → Send Text "Thanks" (no Hang up, exercises the 10 s silence rule).
- [ ] **Step 3:** Connect the Twilio number via the UI; confirm the warning shows the existing Voice URL.
- [ ] **Step 4:** Call: press 1 → hours spoken in full, call ends after; call again: press 2, say a name → custom field saved, "Thanks", call ends ~10 s later; Inbox shows the transcript; composer disabled.
- [ ] **Step 5:** Disconnect; confirm the number's Voice URL is restored. Report results to the user.
