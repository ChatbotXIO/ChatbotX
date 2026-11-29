# Voice channel

Phone calls as a channel. A caller dials a connected Twilio number and talks to the same
bot that answers the chat channels. This first version is IVR-style: the bot speaks
(text-to-speech), the caller answers with the keypad or, only where a flow asks a
question, by voice. AudioCodes (realtime streaming) is a later plan.

Channel type and integration type are both `voice`; the integration package is
`integrations/voice` (`@chatbotx.io/integration-voice`).

## What a call does

- A call starts a **conversation** with the caller (contact inbox source id = the caller's
  phone number) and stores an "Incoming call" message. A withheld caller id (no `From`, a
  word such as `Anonymous`, or one of Twilio's digit sentinels for ANONYMOUS, RESTRICTED,
  BLOCKED, UNKNOWN, UNAVAILABLE, EMPTY — `TWILIO_WITHHELD_CALLER_ID_DIGITS`) gets a per-call
  contact `anonymous:{callId}` with no phone number. The sentinel formatting (with or
  without `+`) still needs confirming in the manual E2E.
- When the worker stores the call start it binds the live call session to that
  conversation (`voiceCallSessionStore.attachConversation`), so the webhook can see a
  pending Get User Data question (re-prompted twice on silence, keypad answers).
- The workspace **Default Reply** flow runs, exactly like for chat channels (no throttle, no
  keyword rules, no AI agent shortcut). If no active Default Reply exists, the caller hears
  "Sorry, this number is not available right now." and the call is hung up.
- Flow output is spoken. Text steps are `<Say>`; quick replies become a **keypad menu**
  (digits 1 to 9, in order). The digits themselves are not read out: write the prompt
  yourself ("Press 1 for sales, 2 for support").
- The **Hang up** action (`voiceHangUp` flow step, Voice only) ends the call after the
  preceding speech.
- Speech recognition is deliberately narrow: **speech only answers a Get User Data step**.
  Spoken words are ignored otherwise, so background noise cannot trigger a flow.

## Twilio setup

1. Open Settings, Channels, Voice (or the channel picker with `?channel=voice`). Voice
   connects into an **existing workspace**; it is hidden in the picker when there is none.
2. Enter the Account SID and Auth Token, then load numbers. The token is only sent in the
   request body, stored encrypted, and never logged or returned.
3. Pick one or more voice-capable numbers and connect. Each number becomes one inbox and
   consumes channel quota. ChatbotX sets the number's Voice URL and Status Callback to
   `<webhookBaseUrl>/integrations/voice/twilio/<inboxId>/voice` and `/status`.

Number rules:

- **Warning, previous configuration is replaced.** A number already pointing at a webhook or
  TwiML App shows an in-use warning (`inUseBy`). Connecting overwrites its Voice URL.
  Disconnecting restores the previous Voice URL and Status Callback (best effort; a failure
  is logged and the disconnect still completes). A previous method that was unset is left
  out of the restore request (Twilio rejects an empty method). A number already pointing at this
  deployment stores an empty previous config so restore clears it.
- **SIP trunk numbers are refused.** A number attached to a SIP trunk would never receive
  calls, so it is reported `failed` with reason `trunkAttached` and gets no inbox or quota.
  Detach the trunk in Twilio first.
- A number **another workspace** holds returns `duplicated` with no workspace detail, so
  ownership is not leaked.
- Connecting a number **this workspace** already holds is a **reconnect**: the new Account
  SID / Auth Token are saved on the existing inbox (the fix for a rotated Auth Token, which
  otherwise fails every webhook signature check) and the number is pointed at that inbox
  again. The stored previous config is kept, so a later disconnect still restores it. A
  rotation affects every number of the account: reconnect each one.
- The Twilio number is configured **after** its inbox and row commit, never inside the
  transaction. If configuring a new number fails, its inbox is rolled back (disconnected)
  and the number is put back on its previous config, best effort (Twilio may have applied
  the update even though the request failed). A failed reconnect keeps its inbox.
- Per-number results carry a **reason code**, never raw provider text:
  `notFound | notVoiceCapable | trunkAttached | duplicated | unknown`.
- Bad credentials return `TWILIO_AUTH_FAILED` (422); Twilio 429/5xx or transport errors
  return a 502 provider-unavailable error.

## Call lifecycle

TwiML webhooks, all under `/integrations/voice/twilio/<inboxId>/<action>`
(`voice | gather | next | silence | status`):

| Event | Behaviour |
|---|---|
| `voice` (call start) | Creates the Redis session. First time only, enqueues `voiceCallStarted`. Answers with a listen block. A duplicate webhook enqueues nothing. |
| Flow sends output | `deliver` queues it in the session and updates the live call with TwiML (`calls.update`). Twilio caps an update's TwiML at 4000 characters, so a long text is split at sentence boundaries (then spaces, then characters) and the later parts are queued; the quick-reply menu follows the last part. |
| `gather` with a digit | A digit mapped in the menu sends that quick reply's postback. The menu is then cleared, so pressing the key again does nothing. Only a message that carries quick replies replaces the menu: a following message without any (a Get User Data question, plain text, a hang up) keeps it, so "press 1 to skip" before a question still works while the question is pending. Any accepted answer (menu key, keyed or spoken answer) clears it. |
| Keypad answers | While a Get User Data step is pending, keys are an answer in progress until `#`. Keys from any document (speak or listen) that were not ended by `#` go to the session's **key buffer** (`appendKeys`), and the call carries on. The answer is the buffer plus the new keys, submitted **only** when `#` ends a Gather. A partial answer is never submitted on its own: not on a listen timeout, not by `silence`, not at hang up. Silence re-prompts the question and drops the buffer (the caller starts over). A lone digit mapped to a quick reply, with an empty buffer and not ended by `#`, still selects its quick reply; `1#` is the answer "1". Any accepted answer, `clearInputExpectation` and the end of the call clear the buffer. **Detecting `#`:** Twilio sends `FinishedOnKey` on every DTMF gather (confirmed from real Call Events: `#` when `#` ended the input, empty when `numDigits` or the timeout did). As a defensive fallback only, if the parameter is ever missing, a Gather from the question's answer-mode document counts as finished and one from any other document does not; each speak document tags its gather URL with its mode (`?m=q|p|a`, part of the signed URL) so the webhook knows which document it came from, and a warning is logged once. **Early window:** `deliver` sets `expectingAnswer` in the session when it stores a part of the question's node (`pendingAnswer` / `keypadAnswer`); until the challenge is written, keys are buffered (a lone unmapped digit is not dropped) and a completed answer is held (see known gaps). `clearInputExpectation` clears the flag. |
| `gather` with speech | Becomes a speech message, accepted only to answer Get User Data. Zero-confidence speech within 2 s of a barge-in is dropped as spurious. |
| Barge-in | A key press while the bot is speaking interrupts it; playback resumes from the queued messages. |
| `silence` | A listen block is a 5 s pause plus Gather's 5 s timeout, so Twilio calls `silence` about **10 s** after playback ends (`LISTEN_WINDOW_MS`). Hangs up at the first `silence` that finds the call idle for 10 s (nothing queued, nothing pending). **While a Get User Data question is pending**, each `silence` re-prompts instead: the question's prompt as last spoken (instruction + question, recorded in the session as `prompt` when that batch went on the line) is spoken again in answer mode and any partial key buffer is dropped; at most **2 re-prompts** (`reprompts`), and the next `silence` hangs up. While only a quick-reply menu is pending, the call listens for **60 s** (the window counts the first listen block: `pendingSince` = that `silence` minus 10 s, never before the last outgoing message), then hangs up. Text still held for a question that never came is spoken at once. A session stuck in "playing" for more than 15 s is treated as stale and resumed. |
| `next` | Plays the next queued messages; a trailing hang up renders `<Say>..</Say><Hangup/>`. |
| Input while speaking | Normally the first key is submitted at once (menu choice or barge-in: `numDigits="1"`, then a 1 s gap before `next`). **Instruction + question as one Gather:** text before a Get User Data step in the same node (`precedesStepQuestion`: the carrier Send Text with the Skip reply, a plain Send Text, all their parts) is **held** in the session (`held`), not spoken. When the question is delivered, the held text and the question go on the line in **one** answer-mode document (one `<Gather ... timeout="5" action="gather?m=a">` around all the `<Say>`s), so nothing the caller types or says falls between two documents; while something is still playing they are queued together and `next` speaks them as one batch. A live update over Twilio's 4000-character cap plays what fits and puts the rest back at the queue front (the last part keeps answer mode). **Hold cap:** held text whose question has not arrived **2 s** (`VOICE_HOLD_CAP_MS`) after the first held item is spoken on its own (pending mode). The cap is a timer in the worker that delivered the text, detached from the send so the chat job (which the flow runner waits for before running the question step) is never delayed; if that worker restarts, the held text is still released by the next delivery for the call, by `next` once the cap passed, by `silence`, or by a hang up (spoken before `<Hangup/>`). Every release takes the held items atomically, so they are never spoken twice or lost. Other speak documents while a question is pending (a retry message) are in **pending mode**: keys and speech (`input="dtmf speech"`, `speechTimeout="auto"`), no digit limit, `#` finishes, and a 1 s gap. The question's own **last part** is in **answer mode**: the same, but it waits 5 s for the answer after the prompt. Accepted speech from either answers the question and resumes the queue; a spurious confidence-0 recognition right after a live update does not. How the call knows: the worker sets `awaitingStepAnswer` on a voice send when the conversation holds a step challenge (written before the prompt is sent) or when a later step of the same node is a Get User Data step (`precedesStepQuestion`, set by the flow runner, so the instruction text sent before the challenge exists is covered), and `stepQuestion` for the question's own prompt (never its retry message). `deliver` stores `pendingAnswer` / `keypadAnswer` on the queued items, so `next` picks the mode from its batch's last item without a database read. A single mapped menu key typed during a pending-mode document selects its quick reply after the 1 s gap (5 s in answer mode). |
| `status` | `completed/failed/busy/no-answer/canceled` ends the session (an answer still held from the early window is submitted first). A Get User Data question still pending is **not** settled here: an answer the caller gave just before hanging up may still be on its way to the worker, which routes it against the challenge. **The next call settles it:** `voiceCallStarted` clears any step challenge asked before that moment (`conversationService.settleStepChallengeStartedBefore`, compare-and-clear on its `challengeId`, worker clock on both sides) before the Default Reply flow runs, because the contact's next call lands in the same conversation and the old question would otherwise swallow its input. Until then the old question can still time out on its own. |
| After a hang up | Once a hang up is handed to Twilio (popped from the queue by `next`, played by a live update, or returned by `silence`), the session is marked `hangingUp`. Every later `gather`, `next`, `silence` or repeated `voice` webhook for that call answers `<Hangup/>` and routes no input, so a key pressed as the call ends cannot keep it open. A send that arrives after that is treated as caller gone. |

Webhooks for a **frozen** workspace: `voice` answers `<Reject/>`, live-call callbacks answer
`<Hangup/>`, and `status` still ends the session.

## Caller gone (voice)

When the caller has already hung up, Twilio rejects the call update with error 21220. The
integration throws `VoiceCallEndedError` (category NOT_FOUND, never retried). The worker
handles it **before** the generic failure path in `sendMessageToChannel`,
`sendFlowStepToChannel` and `sendFlowStep`: the outgoing row is settled as a final failure
(`settleFailedOutgoingMessage`, so removed with `messageRemoved`), and nothing else happens:
no `message:failed`, no Error Log row, no retry, no comment-automation failure or fallback
analytics. See `docs/failed-outgoing-messages.md`.

## Manual and API sends

Voice conversations are bot-only. `createOutgoing` with `sendFrom` `"inbox"` or `"api"`
throws `VOICE_SEND_NOT_SUPPORTED` (422) before any row is written or any flow is enqueued;
this covers the Inbox composer (shows a notice instead) and Inbox send flow,
`messages.create`, `contacts.sendMessage`, `contacts.sendFlow`, contacts auto-replies and
the booking-link route with `send=true`. Automations (no `sendFrom`) are never blocked. Order notifications use `"api"`, so they fail for voice
contacts; the failure is caught and warn-logged.

## Security

- Every webhook is validated with Twilio's `X-Twilio-Signature` (HMAC-SHA1 with the Auth
  Token) before any session change or job enqueue; failure returns 403. Two steps run
  before it and change nothing: the inbox lookup (an inbox id that is not a positive bigint, or an unknown inbox → 404) and the workspace
  freeze check (frozen → `<Reject/>` / `<Hangup/>`). The check lives in the subpath
  `@chatbotx.io/integration-voice/signature` because it uses `node:crypto` and must stay out
  of the builder router graph (invariant 25). The signature is accepted over the URL built
  from the stored base or over the actual public request URL.
- **`webhookBaseUrl`** is stored per number in `IntegrationVoice.auth`: the origin that was
  used to configure Twilio. Every TwiML URL (`voiceTwilioUrl(baseUrl, inboxId, action)`) and
  signature check uses it, falling back to the platform app URL. Changing the public host
  later does not break existing numbers.
- The Auth Token is encrypted at rest; public outputs are explicit projections without
  `auth`.

## Operations

Redis (call session, `packages/redis/src/voice-call-session-store.ts`):

- `voice:call:<callId>`: the session (queue, `playing`, `digitMap`, `pendingSince`,
  `hangingUp`, `keyBuffer`, `expectingAnswer`, `heldAnswer`, `held`, `heldSince`, `prompt`,
  `promptBuild`, `reprompts`, `lastOutgoingAt`, `lastInterruptAt`, `startedAt`, contact and inbox
  ids).
- `voice:active:<inboxId>:<contactSourceId>`: index to the live call of that caller; a newer
  call is not displaced by an older duplicate webhook.
- TTL **3600 s**, refreshed on every write (the index TTL only while it still points at the
  call). All mutations are single Lua scripts.

Worker: `voiceCallStarted` (integration queue, live traffic) runs `processVoiceCallStarted`;
spoken or keyed answers arrive as `incomingMessage` jobs with a voice payload
(`kind: callStarted | speech | digits`, stamped with the webhook receive time `at` so retries
dedupe). Routing for voice allows only a pending step challenge; everything else routes to
`none`. Workspace-scoped jobs hold the blocked-owner guard (invariant 15).

Troubleshooting: caller hears silence, then hangs up after 10 s: check the Default Reply is
active and published, and the worker is consuming the integration queue. 403 on every
webhook: wrong Auth Token or a public URL mismatch with `webhookBaseUrl`.

## Public API

Router `voiceChannels`, scope `channels`, tag Channels (not MCP-default; reachable via
`search_tools`/`call_tool`):

| Procedure | Route | CLI |
|---|---|---|
| `listTwilioNumbers` | `POST /v1/voice-channels/twilio/numbers` | `voice-channels:twilio-numbers` |
| `connectTwilio` | `POST /v1/voice-channels/twilio` | `voice-channels:twilio` |
| `list` | `GET /v1/voice-channels` | `voice-channels:list` |
| `disconnect` | `DELETE /v1/voice-channels/{id}` (integration id) | `voice-channels:delete` |

The UI calls the same functions (`features/integration-voice/lib/connect-twilio.ts`).

## Limits and known gaps

- No language setting: speech recognition and TTS use **en-US**.
- Workspace teardown/purge restores each number's previous Twilio voice config through the
  voice integration's `disconnect` (the same best-effort helper, `restoreVoiceNumber`, as
  `voiceChannels.disconnect`; a failure is warn-logged and never blocks the teardown). A
  pause (tenant suspend) keeps the number pointed at the inbox. The generic connection
  endpoints refuse `voice` (`connectionProviderDedicatedOnly`).
- Two simultaneous calls from the same caller to the same number share one contact and one
  conversation; the newer call receives the remaining replies (the active-call index points
  at it).
- A retried call start (the "Incoming call" row is already stored) still answers the call:
  while the call session is live and not hanging up, it reads the stored row back
  (`voiceCallStartSourceId`) and enqueues the Default Reply flow under the same job id
  (`voice-call-started-<callId>`), so a flow the first attempt enqueued is not doubled. It
  settles only questions asked before the call's start row. A retry after the call ended
  does nothing.
- Voice-only quirks: flow URL/call buttons become voice postbacks; the last message before a
  hang up cannot be barged into.
- The caller's speech, or background noise, can cut a question prompt short: answer mode
  accepts speech, and Twilio stops a `<Say>` inside a speech `<Gather>` as soon as it hears
  speech (standard barge-in).
- Instruction text is held and spoken with the question only when the Get User Data step is a
  later step of the **same node**. Text in a previous node, spoken before the challenge exists,
  still submits the first key and ignores speech: its keys still reach the key buffer once the
  challenge is pending, but speech said during it is lost.
- A menu key on a call (a quick reply such as "press 1 to skip") abandons a pending Get User
  Data question: the worker clears the step challenge on the tap (compare-and-clear on its
  `challengeId`), so later messages are not spoken as if the question still waited and later
  input does not answer it. Chat channels keep their challenge on a tap.
- An answer given early (during the instruction text) does not drop the question queued behind
  it: the answer is taken first, and the queued question is still spoken after it, while or
  after the flow moves on. Answering it again is stored as a stray message.
- An answer completed before the Get User Data step has written its challenge (the early
  window, usually under about 1.5 s after the instruction starts) is **held** in the session
  and submitted by the first webhook that sees the challenge: the next `gather`, the `next` that
  drains the queue (after the question has been spoken), or `silence`. A call that ends first
  submits it anyway, so it is stored, not dropped. Until then the flow does not see the
  answer, so the question is spoken before the answer is applied.
- Between two TwiML documents (a live-call update finishing, then `/next` fetching the next
  message) there is a gap of about 0.8 s with no `<Gather>` active. A key pressed exactly
  then is lost. Instruction text and its question are one document, so this no longer splits
  an answer typed during them; it can still affect other back-to-back messages. Accepted.
- AudioCodes / realtime streaming is a separate, later plan.
