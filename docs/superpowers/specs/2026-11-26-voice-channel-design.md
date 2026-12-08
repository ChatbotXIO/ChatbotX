# Voice channel (Twilio + AudioCodes LiveHub) — design

Status: draft for approval · Date: 2026-11-26 · Branch: `feat/voice-automation`

## 1. Intent

Add a **Voice** channel so a workspace's phone number can answer inbound calls with a scripted,
IVR-style conversation built in the existing flow builder. A call runs the workspace's
**Default Reply** flow: the bot speaks Send Text messages, asks Get User Data questions and
listens for the spoken answer, offers quick replies the caller picks with the phone keypad, runs
Actions (tags, custom fields, webhooks…), and ends the call.

Two telephony providers, chosen per inbox:

- **Twilio** — the workspace brings its own Twilio account (Account SID + Auth Token) and picks
  which of its numbers to connect.
- **AudioCodes LiveHub** — the workspace buys the number, creates an *AudioCodes Bot API* bot
  connection and the routing rule in LiveHub; in ChatbotX it only enters its phone numbers and
  copies a Bot URL + token into LiveHub.

Hard constraint from the request: **flows keep running asynchronously in the worker; the worker
does not change how it runs.** The voice integration adapts the providers to that model.

## 2. Goals, non-goals, anti-goals

**Goals**
- Inbound calls on Twilio and AudioCodes numbers run the Default Reply flow end to end.
- Flow builder: *Choose Channel → Voice* offers only **Send Text** (text + quick replies),
  **Get User Data**, and **Actions**; Actions contains a new **Voice → Hang up** group/action.
- Messages that arrive late (Smart Delay, slow webhook action) are still spoken during the call.
- Every operation has a public API procedure (AGENTS.md invariant 23) and so shows up in CLI/MCP.

**Non-goals (this version)**
- Keywords, the default AI agent, or any automated response on the caller's speech. Speech is
  only consumed as the answer to a pending Get User Data question.
- Agents replying from the Inbox into a live call (composer disabled for Voice conversations).
- Outbound calls, call transfer, recording, voicemail, broadcasts/sequences to Voice.
- A language setting: Twilio speech recognition and TTS are fixed to **en-US**. AudioCodes
  language/voices are configured in LiveHub.
- Choosing quick replies by speaking the label (keypad only).
- Streaming audio / speech-to-speech (Twilio ConversationRelay, AudioCodes Voice Bot API).

**Anti-goals (would be a failure even if it "works")**
- A message that interrupts or cuts off the one being spoken.
- A call left open forever after the flow is done.
- Overwriting a Twilio number's existing Voice URL silently, or not restoring it on disconnect.
- A webhook / WebSocket endpoint that accepts unauthenticated traffic for a workspace.
- Failed sends after the caller hung up showing up as errors (Error Log, retries, failed messages).

## 3. Evidence (POC, 2026-11-26)

A throwaway POC (single Node server + fake async "worker" behind a Cloudflare tunnel) was run
against a real Twilio trial number and a real LiveHub bot connection.

| Finding | Source |
|---|---|
| Twilio: `POST /Calls/{CallSid}` with `Twiml=` replaces the live call's instructions; 286–879 ms per request | calls 3–4 |
| Twilio: an update **cuts off** speech in progress; a later update replacing an active `<Gather>` can post a spurious `SpeechResult` with `Confidence=0` | call 3 |
| Twilio: `<Say>…</Say><Redirect>/next</Redirect>` — Twilio fetches `/next` only when speech finished, so it is a reliable "playback done" signal; queueing behind it gives clean sequencing | call 4 |
| Twilio: updating a finished call returns **21220** "Call is not in-progress" | call 4 |
| Twilio: `X-Twilio-Signature` validation (HMAC-SHA1, Auth Token) works through the tunnel; speech recognition (`input="speech"`) returns `SpeechResult` + `Confidence` | calls 1–4 |
| Hold mode (webhook waits ≤12 s for worker replies) works but splits multi-message replies and cannot speak late messages until the caller talks | call 2 |
| LiveHub (HTTP mode) sends `capabilities:["websocket"]` on conversation create and **opens a WebSocket to our `websocketURL`** (UA `VAIC/1.0`, `Authorization: Bearer <token>`); activities pushed on it at any time are spoken in order — no cut-offs | AudioCodes call |
| LiveHub sends `Authorization: Bearer <token>` on every request; on saving the bot connection it also sends one **unauthenticated** `GET` probe | AudioCodes call |
| LiveHub `start` event carries `caller`, `callerDisplayName`, `callee`, `vaigConversationId`; hang-up arrives as `POST disconnectURL` `{reason:"Client Side", reasonCode:"client-disconnected"}` | AudioCodes call |
| `callee` was `"LiveHub"` — the call used LiveHub's built-in test button; LiveHub docs state `callee` is the called phone number on real calls | **unverified** (§9) |

## 4. Approaches considered

1. **Push (chosen).** Webhooks enqueue and return immediately; the voice integration's
   `sendMessage` delivers asynchronously — Twilio via the live-call update API with a
   Redis-backed playback queue drained on `/next`; AudioCodes via Redis → a WebSocket endpoint
   in `apps/realtime` → LiveHub. *Pros:* late messages and Hang up work at any time, no cut-offs,
   worker unchanged. *Cons:* a new WebSocket endpoint in `apps/realtime`; per-call state in Redis.
2. **Hold.** Webhooks block (≤12 s / ≤15 s) waiting on Redis for the worker's replies and return
   them in the HTTP response. *Pros:* no WebSocket, no update API. *Cons:* splits multi-message
   replies, late messages wait for the caller to speak, and Hang up cannot be executed on time —
   incompatible with the Hang-up decision.
3. **Mixed** (Twilio push, AudioCodes hold). Avoids the WebSocket but keeps option 2's AudioCodes
   defects and two delivery models.

Rejected outright: Twilio ConversationRelay / AudioCodes Voice Bot API (audio streaming, needs our
own STT/TTS handling) — far beyond an IVR-style flow.

## 5. Behaviour (decided with the product owner)

### 5.0 Which flow a call runs (product decision)
Calls run the **workspace-wide Default Reply** (`Workspace.defaultReply`, Settings → General) —
the same flow chat channels fall back to. No separate "call flow" setting.

Consequences the builder must respect:
- `Choose Channel` is an **editor-only** constraint (`apps/worker/src/integration/handlers/step.ts:563`
  maps it to nothing at runtime). A workspace that uses Voice **and** chat channels shares one
  Default Reply flow; that is accepted for this version. Document it in the Voice connect screen
  and in `docs/voice.md` ("the Default Reply flow also answers calls; build it for voice").
- Because a Voice call may run a flow authored as omnichannel, the voice integration must
  tolerate any step at runtime: unsupported content is skipped (§6.5), Get User Data and quick
  replies still work.
- `voiceHangUp` is **worker-kind** (publishable anywhere; a no-op on non-voice conversations),
  but the **menu** offers it only when the node's channel is Voice (§5.2).

### 5.1 Call lifecycle
1. **Call starts** → resolve inbox → find/create contact by caller number (E.164) → conversation
   as for any channel → start the workspace's **Default Reply flow directly** (`sendFlow`),
   **bypassing** keywords, the default AI agent, and the Default Reply frequency throttle — every
   call is answered.
   - Contact identity *(my call)*: one contactInbox per Voice inbox keyed by the caller's E.164
     number, linked to an existing contact with the same phone the same way other phone-keyed
     channels (WhatsApp) do. **Withheld/anonymous caller IDs** get a per-call identifier
     (`anonymous:{callId}`) so concurrent anonymous calls never share a contactInbox.
2. **No Default Reply configured / flow inactive** → speak a fixed English line
   ("Sorry, this number is not available right now.") and hang up. (Wording: builder's call.)
3. **Caller speaks** → stored as an inbound text message (transcript). Only a pending
   **Get User Data** challenge (`challenge.type === "step"`) routes it to `runChallenge`, exactly
   as in chat (including the existing retry/invalid-answer behaviour). Any other speech —
   including while a quick-reply retry challenge is armed — is **ignored** (no automated response,
   no retry count). Spurious recognitions (`Confidence=0` within ~2 s of an update interrupting a
   listen) are dropped before enqueueing. *(my call: quick replies are keypad-only.)*
4. **Caller presses keys**
   - If the last spoken message had quick replies, a single digit *N* selects the *N*-th quick
     reply and is delivered as that quick reply's selection (same handling as a chat quick-reply
     tap). Unmapped digits are ignored.
   - *(my call)* If a Get User Data question of type **number / phone / date** is pending, the
     caller may instead key the answer and finish with `#` (or a 5 s inter-digit timeout); the
     digit string is the answer. When a node has both, a single digit that maps to a quick reply
     wins; otherwise digits go to Get User Data.
   - *(my call)* Keys pressed **while the bot is speaking** count (DTMF barge-in); speech does not
     barge in.
5. **Call ends** by one of:
   - **Hang up action** in the flow — after everything queued before it has been spoken.
   - **Auto hang-up on silence** *(my call on the numbers)* — playback finished, nothing queued,
     nothing pending, and no new outgoing message for **10 s**. "Pending" means: a Get User Data
     challenge on the conversation, or the last spoken message had quick replies. While pending,
     the call keeps listening for at most **60 s** (regardless of the step's own autoSkip /
     follow-up settings, which are days-scale for chat), then hangs up. The flow's own timeout
     paths keep running in the worker after the call ends; their sends are dropped (§6.5).
     Known trade-off: an Action slower than 10 s with nothing pending ends the call early;
     Wait/Smart Delay are not offered for Voice.
   - **Caller hangs up** → call state cleared; any later send for that call is dropped (§6.5).
6. **Plan/quota** *(my call)*: Voice behaves like other channels — each number is an inbox
   (channel/inbox limits apply), `Tenant.hiddenChannels` / `resolveChannelPolicy` gate it, spoken
   bot messages count as bot messages in quota. A quota-blocked send is dropped; if it leaves
   nothing to say, the silence rule ends the call.

### 5.2 Flow builder
- `Choose Channel` lists **Voice** once the workspace has ≥1 Voice inbox
  (`allInboxConfigs` / `useConfiguredInboxTypeOptions`).
- With Voice selected, the send-message menu offers only **Send Text**, **Get User Data**,
  **Actions**. The channel flow policy alone cannot express this: `defineChannelFlowPolicy`
  marks every worker-kind step (e.g. `typing`, Messenger actions) as supported. So:
  - new `voice` policy: `supported: [sendText, sendQuickReply]`, no buttons, text limit builder's call;
  - an explicit **Voice menu allowlist** in `send-message/menu.tsx` (`sendText`, `getUserData`,
    `actions` only — no `typing`);
  - a new policy field for the **quick-reply count limit** (Voice = **9**; today quick replies
    are capped only by `MAX_QUICK_REPLIES = 10` in `packages/flow-config/src/nodes/send-message.ts:85`),
    enforced by the editor and publish validation.
- **Send Text**: text is spoken; buttons are not available; **quick replies are available** and
  picked by keypad 1–9. The flow author writes the keypad instructions in the text themselves
  ("Press 1 to order, press 2 for opening hours") — the system does **not** append prompts.
- **Get User Data**: all existing answer types are kept; the question is spoken and the spoken
  answer is validated as in chat. The Skip button and any button-style choices are hidden for
  Voice. Builder UI shows a hint that email/URL answers are unreliable over speech.
- **Actions** *(my call on the list)*: when the channel is Voice, `performActionMenus` receives
  the channel (new parameter — today it gets none, `send-message/menu.tsx:155`) and shows an
  explicit allowlist: contact data (tags, custom fields, notes, clear field), conversation
  (assign / auto-assign, follow, archive, mark read/unread, enable/disable bot), integrations and
  automation that run server-side (external request/webhook, Google Sheets, email marketing
  syncs, Make/n8n, pipelines, sequences, execute JavaScript, condition/data helpers, AI text
  actions). Hidden for Voice: the **Messenger** group (today always shown,
  `perform-action/menu.tsx:668-705`), typing, and anything that sends media/links/buttons to the
  contact. A new group **Actions → Voice → Hang up** is shown **only** when the channel is Voice.
  At runtime Hang up is a no-op on any other channel.

### 5.3 Inbox
- Voice conversations appear in the Inbox with the transcript (caller speech as inbound text,
  spoken bot messages as outbound, keypad choices as the selected quick reply).
- The composer is disabled for Voice conversations (no agent replies into calls).
- *(my call)* The public API / CLI / MCP `messages.send` (and any other send-into-conversation
  procedure) **rejects** Voice conversations with a typed error (e.g. `VOICE_SEND_NOT_SUPPORTED`),
  enforced in the service so UI and API agree.
- *(my call)* A bot message the worker sends after the caller hung up (never spoken) is **removed**
  from the transcript with the existing `messageRemoved` realtime event, and **not** logged to the
  Error Log — a hang-up is not a delivery failure. Add this "caller gone" category to
  `docs/failed-outgoing-messages.md`.

## 6. Technical design

### 6.1 Channel model
- New `ChannelType` value **`voice`** (`packages/utils/src/channel.ts`) — follow invariant 3
  (fix every `Record<ChannelType, …>`, e.g. `CHANNEL_FLOW_POLICIES`, `CHANNEL_CAPABILITIES`).
- New integration package **`integrations/voice`** (`@chatbotx.io/integration-voice`), copied
  from the Telegram skeleton per the `integration-channel` skill, with a **provider** discriminator
  (`twilio` | `audiocodes`) inside. One channel type keeps Choose Channel showing a single "Voice".
- **One inbox per phone number** for both providers.
- Storage (exact schema: builder's call, per `drizzle-database` + `workspace-purge` skills):
  - Per inbox: provider, E.164 phone number; Twilio: Account SID, **encrypted** Auth Token,
    `IncomingPhoneNumber` SID, and the number's **previous voice configuration**
    (VoiceUrl/Method, StatusCallback/Method, VoiceApplicationSid) for restore on disconnect.
  - Per workspace (AudioCodes): one endpoint credential — token **hash** + display prefix,
    created on first AudioCodes connect, regenerable. Token minted like API-channel tokens
    (`generateBearerToken`-style with a `cbx_voice_` prefix, shown once).
  - New tables carry `workspaceId` with an indexed FK and are covered by workspace purge.

### 6.2 Connect / disconnect
**Twilio**
1. Form: Account SID + Auth Token. Connect button disabled.
2. "Load numbers" → validates credentials (`GET /Accounts/{sid}.json`) and lists
   `GET /IncomingPhoneNumbers.json` (voice-capable only). Each row shows the number and, if it has
   a Voice URL / application / trunk already, a warning "currently used by …; connecting replaces
   it". Numbers already connected to a ChatbotX inbox are marked and not selectable.
3. User selects ≥1 number → Connect enabled → per number: save previous config, set
   `VoiceUrl`/`StatusCallback` (POST) to our endpoints, clear `VoiceApplicationSid`, create inbox.
   Partial failures reported per number (mirror `channel-connect` row status pattern).
4. Disconnect → restore the saved previous config (or clear if none), delete inbox.

**AudioCodes**
1. Form: one or more phone numbers (E.164).
2. On connect: create one inbox per number; ensure the workspace endpoint credential exists.
3. Show **Bot URL** `…/api/voice/audiocodes/{workspaceId}` and the **token** (once; afterwards
   prefix + "Regenerate"), with step-by-step LiveHub instructions: Bot connection type
   *AudioCodes Bot API*, **HTTP mode**, Bot URL, token in Security, route numbers to it.
   No DTMF setting is needed — we enable it per call (§6.3).
4. Disconnect removes the inbox; the credential is deleted when the last AudioCodes inbox goes.

### 6.3 Endpoints (builder route handlers, public — add prefixes to `PUBLIC_ROUTES`)
**Twilio** — `/api/voice/twilio/{inboxId}/{voice|gather|next|silence|status}`
- Every request: validate `X-Twilio-Signature` with the inbox's Auth Token against the exact
  public URL + sorted form params (as in the POC); 403 otherwise.
- `voice`: create call session (§6.4), enqueue "call started" job, respond *listen* TwiML.
- `gather`: `SpeechResult` → enqueue inbound text (after spurious filter); `Digits` → map to quick
  reply (§5.1.4) and enqueue; respond *listen* TwiML (or the queued messages if any).
- `next`: playback finished — if the queue has items respond `<Say>…</Say>…<Redirect>/next`,
  if a hang-up marker is reached respond `<Hangup/>`, else mark not playing and respond *listen*.
- `silence`: reached when a listen times out — apply the auto hang-up rule (§5.1.5): respond
  `<Hangup/>` or *listen* again.
- `status`: `completed`/`failed`/`busy`/`no-answer` → clear session.
- *listen* TwiML = `<Gather input="dtmf speech" speechTimeout="auto" language="en-US"
  finishOnKey="#" timeout="5" action=".../gather"><Pause length="10"/></Gather><Redirect>.../silence</Redirect>`;
  `numDigits="1"` when only quick replies are pending (single key), omitted when a
  number/phone/date Get User Data is pending (keys until `#`).
- *speak* TwiML (DTMF barge-in) = `<Gather input="dtmf" numDigits="1" timeout="1" action=".../gather">
  <Say>…</Say></Gather><Redirect>.../next</Redirect>` — a key pressed during speech posts to
  `gather`; otherwise Twilio continues to `/next` when speech ends (adds ≤1 s; builder may tune).

**AudioCodes** — Bot API, HTTP mode
- `GET /api/voice/audiocodes/{workspaceId}` → `200 {"type":"ac-bot-api","success":true}` **without
  auth** (LiveHub's unauthenticated save probe; reveals nothing).
- All other requests require `Authorization: Bearer <token>` matched by hash for that workspace.
- `POST …/{workspaceId}` (create) → resolve inbox by `callee` among the workspace's AudioCodes
  numbers; if no match and the workspace has exactly one AudioCodes inbox, use it; otherwise
  `200` + speak an error line then hang up. Respond `activitiesURL`, `refreshURL`,
  `disconnectURL` (`…/{workspaceId}/conversations/{conversationId}/…`), `expiresSeconds: 120`,
  and `websocketURL` pointing at `apps/realtime`.
- `activities`: `start` event → caller/callee, create session, enqueue "call started"; `message`
  → inbound text; `{type:"event", name:"DTMF", value:"<digits>"}` → quick reply / Get User Data
  per §5.1.4; respond `{}` immediately.
- LiveHub ignores keypad input by default (`sendDTMF` defaults to false). As the **first frame
  on every call's WebSocket**, `apps/realtime` sends
  `{"activities":[{"type":"event","name":"config","sessionParams":{"sendDTMF":true}}]}` — verified:
  keys then arrive as `{"type":"event","name":"DTMF","value":"3"}` even though the bot connection
  has DTMF off. Multi-digit answers: buffer single-digit events until `#` in session state, or
  send a `config` with `dtmfCollect` settings when a number/phone/date question is spoken —
  builder's call after a quick test.
- `refresh` → `{expiresSeconds:120}`; `disconnect` → clear session, `{}`.

All endpoints respect workspace state: frozen / scheduled-for-deletion / blocked owner →
refuse the call (Twilio `<Reject/>`; AudioCodes non-200 on create).

### 6.4 Call session state (Redis)
Key per active call (TTL ~1 h, refreshed on activity), plus an index
`contactInboxId → active callId` so the worker-side send handler can find the live call:
`{ provider, callId (CallSid | LiveHub conversation), workspaceId, inboxId, contactInboxId,
conversationId, playing, queue[], digitMap, lastOutgoingAt, hangupPending }`.
`pending` (input expected) is kept **in the session**, not read from the DB, because
`apps/realtime` cannot reach the DB: the voice integration sets it when it speaks a Get User Data
question (step type, answer kind) or a message with quick replies, and clears it when an inbound
answer/keypress is enqueued or the 60 s cap expires.
Concurrency: all mutations of one call's state go through a single atomic step (Lua script or
`WATCH`/`MULTI`) — see `reliability-concurrency` skill — because `/next` and `sendMessage` race.

### 6.5 Outbound (worker → caller) — `integrations/voice` `sendMessage` / `sendFlowStep`
- Look up the active call for the contactInbox. **None → "caller gone"**: not a failed send, no
  retry, no Error Log; the stored outbound message is removed (`messageRemoved`), see §5.3.
- Text (+ quick replies → `digitMap` 1..9 → payload) is delivered:
  - **Twilio:** if not playing → `POST /Calls/{sid}` `Twiml=<Say>text</Say><Redirect>/next`
    and set playing; else append to queue. **21220 → drop silently and clear session.**
  - **AudioCodes:** publish `{activities:[{type:"message",text}]}` to the call's Redis channel;
    `apps/realtime` forwards it. If the socket is not connected yet, the message is buffered
    (Redis list) and flushed on connect.
- Unsupported content (images, buttons…) cannot be authored for Voice; if one arrives anyway
  (e.g. omnichannel flow), it is skipped and logged at debug.
- **Hang up step:** Twilio → append a hang-up marker to the queue (or `Twiml=<Hangup/>` if idle);
  AudioCodes → publish `{type:"event", name:"hangup"}` after queued messages.

### 6.6 `apps/realtime` — AudioCodes WebSocket endpoint
- New route (e.g. `/voice/audiocodes/{workspaceId}/{conversationId}`) on the existing
  uWebSockets gateway. LiveHub **connects to us**; the handshake must carry the workspace's
  Bearer token (hash check) and the conversation must have an active session.
- On connect, first send the `config` event enabling DTMF (§6.3).
- The holding instance subscribes to that call's Redis channel and forwards frames; LiveHub never
  sends on this socket. Close on disconnect / session end.
- Multi-instance: whichever instance holds the socket subscribes; publishers don't need to know
  where it lives. Flush the buffer on connect.
- Auto hang-up timer for AudioCodes lives here (it holds the only long-lived handle on the call):
  see §9 item 4 for how "playback finished" is detected.
- Public reachability: the realtime host must be reachable by LiveHub over `wss://`.

### 6.7 Worker touch points (minimal, no change to how it runs)
- Inbound routing: for `voice` conversations, only a `step` challenge routes to `runChallenge`;
  everything else routes to **none** instead of `automatedResponse` / `quickReply` challenge
  (single channel check in `resolveIncomingTextRouting`, `apps/worker/src/integration/routing.ts:59-68`).
- Send-into-conversation guard for Voice (§5.3) lives in the message service, not the worker.
- "Call started" job: runs the Default Reply flow directly (reusing `triggerDefaultReplyFlow`'s
  active-flow checks but **without** the throttle), or the fallback line + hang up.
- New **worker-kind** step type `voiceHangUp` (§5.0): the worker calls the voice integration's
  hang-up handler when the conversation is a Voice conversation, otherwise no-op
  (`flow-step-development` skill; register in every node/step map per invariant 16).

### 6.8 Public API, CLI/MCP, templates
- Public procedures (`features/integration-voice/api/public.ts`, workspace-token auth):
  `voice.twilio.listNumbers`, `voice.twilio.connect`, `voice.audiocodes.connect`,
  `voice.audiocodes.regenerateToken`, `voice.audiocodes.getEndpoint`, `voice.disconnect`.
  UI calls the same service functions. Then run the `cli-mcp-docs` skill.
- Templates: `voiceHangUp` has no id references; register it per `template-integration`.
  Voice inboxes are not template-copied (channel connections never are).

### 6.9 Security
- Twilio signature on every request; Auth Token encrypted at rest; never logged.
- AudioCodes token stored as hash only; compared by hash; never logged; URLs never contain it.
- Run the `security-review` skill (webhooks, untrusted transcript text → it is stored and passed
  to flows exactly like chat text, no extra trust).

## 7. Edge cases
- Same caller calls two numbers at once → two contactInboxes → two independent sessions.
- Same caller calls the same number twice concurrently → second call: builder's call (reject with
  busy, or replace the index entry); must not cross-wire messages.
- Flow sends after the caller hung up → dropped silently (§6.5).
- Very long text → split at sentence boundaries; limit per policy.
- Default Reply flow uses steps not allowed for Voice (authored as omnichannel) → unsupported
  content skipped; Get User Data / quick replies still work.

## 8. Testing
- Unit: TwiML builders, signature validation, Bot API handlers, session state transitions
  (playing/queue/hang-up marker/silence rule), digit→quick-reply mapping, 21220 handling.
- Integration (`apps/builder/__tests__`, `apps/worker/__tests__`): inbound routing for `voice`,
  call-started job bypasses throttle, hang-up step, dropped sends.
- Realtime: WS auth, buffer flush, cross-instance delivery.
- Manual: the POC call scripts against a real Twilio number and a LiveHub bot connection.

## 9. Verify before implementation (facts, not decisions)
1. **AudioCodes `callee` on a real PSTN call** equals the dialed number (format?) — inbox
   resolution depends on it.
2. **DTMF**: ✅ Twilio (`Digits=1` posted to the Gather action). ✅ AudioCodes after a per-call
   `config` event with `sessionParams.sendDTMF=true` (nothing arrived without it). Still to check:
   multi-digit input (per key vs `dtmfCollect`).
3. **AudioCodes hang-up ordering**: does a `hangup` event pushed after messages wait for them to
   be spoken?
4. **AudioCodes "playback finished / caller silent" signal** for auto hang-up: test the Bot API
   `userNoInputTimeoutMS` / `noUserInput` event; fallback = estimate speech duration from text
   length + 5 s.
5. Twilio upgraded (non-trial) account behaviour is unchanged (trial adds a prompt only).

## 10. Left to the builder
Exact table/column names, Redis key layout and Lua vs. WATCH, fallback wording, text length limit
and sentence splitting, UI copy (via i18n), the concurrent-same-caller rule (§7), and how
`apps/realtime` exposes its public WS base URL to the builder.
