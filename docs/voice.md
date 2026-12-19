# Voice channel

Phone calls as a channel. A caller dials a connected number and talks to the same
bot that answers the chat channels. Two providers carry the call: **Twilio** (TwiML
webhooks) and **AudioCodes LiveHub** (Bot API over HTTP plus a WebSocket). Both are
IVR-style: the bot speaks (text-to-speech), the caller answers with the keypad or, only
where a flow asks a question, by voice. The call state machine (Redis session, call
rules, worker flow) is shared; the sections below say where the providers differ.

Channel type and integration type are both `voice`; the integration package is
`integrations/voice` (`@chatbotx.io/integration-voice`).
The Twilio REST basics (auth header, error mapping, account and number lookup) live in `@chatbotx.io/twilio`, shared with the SMS channel (`docs/sms.md`).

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
- The **Transfer call** action (`voiceTransferCall` flow step, Voice only) transfers the
  call to a phone number after the preceding speech. The number is E.164 (`+14155552671`)
  or an expression with `{{variables}}`; the worker resolves it and checks it with
  `normalizeDialablePhoneNumber`, and an invalid number transfers nothing (warn-logged).
  It rides the queue as the call's terminal item, `{ kind: "hangup", transferTo }`, so it
  has every hang-up guarantee (queued and held text is spoken first, nothing after it is
  spoken, a requeued one is retaken). The session records `transferTo` with `hangingUp`.
  Twilio renders `<Say>..</Say><Dial><Number>+1..</Number></Dial>` (no action: the call
  ends when the transferred leg ends; the callee sees the caller's number). LiveHub gets a
  `transfer` event with `activityParams.transferTarget: "tel:+1.."` (SIP REFER), which
  needs a **Transfer routing rule** for the bot connection in LiveHub. A lost frame is
  re-sent as the same transfer on the next `noUserInput`.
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

## Call lifecycle (Twilio)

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
| `next` | Plays the next queued messages; a trailing hang up renders `<Say>..</Say><Hangup/>` (a transfer: `<Say>..</Say><Dial><Number>..</Number></Dial>`). |
| Input while speaking | Normally the first key is submitted at once (menu choice or barge-in: `numDigits="1"`, then a 1 s gap before `next`). **Instruction + question as one Gather:** text before a Get User Data step in the same node (`precedesStepQuestion`: the carrier Send Text with the Skip reply, a plain Send Text, all their parts) is **held** in the session (`held`), not spoken. When the question is delivered, the held text and the question go on the line in **one** answer-mode document (one `<Gather ... timeout="5" action="gather?m=a">` around all the `<Say>`s), so nothing the caller types or says falls between two documents; while something is still playing they are queued together and `next` speaks them as one batch. A live update over Twilio's 4000-character cap plays what fits and puts the rest back at the queue front (the last part keeps answer mode). **Hold cap:** held text whose question has not arrived **2 s** (`VOICE_HOLD_CAP_MS`) after the first held item is spoken on its own (pending mode). The cap is a timer in the worker that delivered the text, detached from the send so the chat job (which the flow runner waits for before running the question step) is never delayed; if that worker restarts, the held text is still released by the next delivery for the call, by `next` once the cap passed, by `silence`, or by a hang up (spoken before `<Hangup/>`). Every release takes the held items atomically, so they are never spoken twice or lost. Other speak documents while a question is pending (a retry message) are in **pending mode**: keys and speech (`input="dtmf speech"`, `speechTimeout="auto"`), no digit limit, `#` finishes, and a 1 s gap. The question's own **last part** is in **answer mode**: the same, but it waits 5 s for the answer after the prompt. Accepted speech from either answers the question and resumes the queue; a spurious confidence-0 recognition right after a live update does not. How the call knows: the worker sets `awaitingStepAnswer` on a voice send when the conversation holds a step challenge (written before the prompt is sent) or when a later step of the same node is a Get User Data step (`precedesStepQuestion`, set by the flow runner, so the instruction text sent before the challenge exists is covered), and `stepQuestion` for the question's own prompt (never its retry message). `deliver` stores `pendingAnswer` / `keypadAnswer` on the queued items, so `next` picks the mode from its batch's last item without a database read. A single mapped menu key typed during a pending-mode document selects its quick reply after the 1 s gap (5 s in answer mode). |
| `status` | `completed/failed/busy/no-answer/canceled` ends the session (an answer still held from the early window is submitted first). A Get User Data question still pending is **not** settled here: an answer the caller gave just before hanging up may still be on its way to the worker, which routes it against the challenge. **The next call settles it:** `voiceCallStarted` clears any step challenge asked before that moment (`conversationService.settleStepChallengeStartedBefore`, compare-and-clear on its `challengeId`, worker clock on both sides) before the Default Reply flow runs, because the contact's next call lands in the same conversation and the old question would otherwise swallow its input. Until then the old question can still time out on its own. |
| After a hang up | Once a hang up is handed to Twilio (popped from the queue by `next`, played by a live update, or returned by `silence`), the session is marked `hangingUp`. Every later `gather`, `next`, `silence` or repeated `voice` webhook for that call answers `<Hangup/>` and routes no input, so a key pressed as the call ends cannot keep it open. A send that arrives after that is treated as caller gone. |

Webhooks for a **frozen** workspace: `voice` answers `<Reject/>`, live-call callbacks answer
`<Hangup/>`, and `status` still ends the session.

## AudioCodes setup

AudioCodes LiveHub is connected by **number only**: there are no credentials to store
(Settings, Channels, Voice, AudioCodes tab; or the public API `connectAudioCodes`). Each
distinct number becomes one Voice inbox and consumes channel quota (result reasons:
`duplicated` for a number another workspace holds, or this workspace holds as a Twilio
number; `unknown` otherwise).

- **One Bot URL per workspace plus a token.** The URL is
  `<webhookBaseUrl>/integrations/voice/audiocodes/<workspaceId>`. The token has the form
  `cbx_voice_<random>`; only its SHA-256 hash and a 12-character display prefix are stored.
  It is **shown once**, on the connect call that mints it (later calls return
  `token: null`), and can be **regenerated** (`regenerateAudioCodesToken`); the old token
  stops working at once (see the last bullet: calls in progress are dropped). `endpoint` in the connect result is `null`
  only when no number connected and the workspace has no endpoint yet; otherwise it is the
  existing endpoint with `token: null`.
- **LiveHub steps (HTTP mode).** In LiveHub, add a bot connection of type Bot API in HTTP
  mode, set its URL to the Bot URL and its token to the voice token (sent as
  `Authorization: Bearer <token>`), and route the phone number to that bot. Saving the
  connection makes LiveHub probe the URL with `GET`, answered `200
  {"type":"ac-bot-api","success":true}` without auth.
- **WebSocket.** The create response returns `websocketURL`:
  `wss://<app>/ws/voice/audiocodes/<conversationId>`. It is served by `apps/realtime`, so
  the deployment must route `/ws` to realtime (in local dev `apps/builder/next.config.ts`
  rewrites `/ws/:path*` to `REALTIME_PROXY_URL`; in production the load balancer or Caddy
  does, outside this repository). Realtime checks the same Bearer token against the
  conversation record on the upgrade. Whether the production `/ws` routing forwards the
  `Authorization` header on the WebSocket upgrade is **not verified**: no proxy config is in
  the repository and the Next rewrite is dev-only. Verify it on the first deployment; if it
  strips the header, every socket is refused with 401 and the call is silent.
- **The endpoint is removed with the last number**: disconnecting the last AudioCodes number
  deletes the endpoint (`getAudioCodesEndpoint` is 404 again) and its token.
- **Regenerating the token drops calls in progress.** Every Bot API POST (activities,
  refresh, disconnect) re-verifies the bearer against the **current** endpoint row, so after
  a regenerate a live call's requests get 401 until LiveHub has the new token. Realtime
  checks the original hash stored on the conversation record (it has no database access), so
  a call created before the regenerate cannot re-open its socket with the new token.
  Regenerate when no calls are live.

## AudioCodes call lifecycle

LiveHub POSTs to the Bot URL (all with the Bearer token; a bad or missing token is 401):

| Request | Behaviour |
|---|---|
| `POST <botUrl>` (create) | Body `{"conversation": "<id>"}`. The id must match `^[A-Za-z0-9._-]{1,128}$` (400 otherwise). A frozen workspace is 403. An id that another workspace's record holds is 409 (record keys are global). Stores the conversation record (`voice:ac:conv:<id>`, 1 h TTL) and returns `activitiesURL`, `refreshURL`, `disconnectURL`, `websocketURL` and `expiresSeconds: 120`. |
| `.../conversations/<id>/activities` | Body `{"activities":[...]}`, handled in order. An unknown or other-workspace conversation is 404. |
| `.../refresh` | LiveHub calls it about every 90 s; re-opens the conversation record, which extends its 1 h TTL so calls longer than an hour keep their link. Answers `{"expiresSeconds":120}`. |
| `.../disconnect` | The call ended: an answer still held is submitted, the session ends, the record and outbox are deleted. A pending question is not settled here (the next call settles it, as for Twilio). |

Everything ChatbotX says goes out as frames on the conversation's WebSocket:
`{"activities":[{id,timestamp,type,...}]}`. The builder route and the worker push frames to
the Redis outbox and publish the conversation id on `voice:ac:notify`; the realtime
instance holding the socket drains the outbox and sends. On every socket open (reconnects
included) the first frame is the base config
(`sendDTMF: true`, `bargeIn: false`, `bargeInOnDTMF: true`, events `noUserInput` and
`playFinished`, `userNoInputTimeoutMS: 10000`, `userNoInputRetries: 100`,
`dtmfCollect: false`), plus the collect params when the session is collecting, then one
drain.

| Event | Behaviour |
|---|---|
| `start` | Reads `caller` and `callee` (the `callee` is logged on every start). Picks the inbox by comparing the `callee` digits with the workspace's AudioCodes numbers; no match (the LiveHub test button sends `"LiveHub"`) uses the only AudioCodes inbox, and with two or more the caller hears "Sorry, this number is not available right now." and the call is hung up. Creates the session (`provider: "audiocodes"`) and enqueues `voiceCallStarted` once; a duplicate `start` enqueues nothing. |
| Batches | **One batch is on the line at a time.** A batch is the queued says joined as one message (its id is the session's `playbackId`), followed by a `hangup` event when the batch ends the call (a `transfer` event when the hang up carries `transferTo`). The next batch is sent on `playFinished` for that `playbackId`, because LiveHub drops everything it still has queued when the caller barges in. A `playFinished` for another playback (a message a key aborted, an ignored one) changes nothing. The whole text of a flow message is one item: no 4000-character split and no hold cap (LiveHub has no size limit, and the instruction text is simply the first part of the batch). |
| Barge-in | Session `bargeIn` is off. A message carries `activityParams: {bargeIn: true}` only when its batch ends in a pending question (`pendingAnswer` or `keypadAnswer`), so speech or keys interrupt it only then. Other messages play to the end; keys still count (`bargeInOnDTMF`). |
| Collect on / off | While a Get User Data question is pending or about to be asked, `deliver` sets the session's `dtmfCollect` and pushes the collect params (`dtmfCollect: true`, submit digit `""`, inter-digit timeout 3000 ms, max 30 digits) before the speech. A failed push rolls the flag back. An accepted answer (or a flushed held answer) sets it off and pushes `{"dtmfCollect":false}`. |
| `DTMF` | Per-key mode outside collection (menu keys, stray digits as for Twilio). While collecting, the event carries the whole collected value. **Every DTMF event handled while `dtmfCollect` is on is acked with an empty `config` event**, otherwise LiveHub ignores later keys for about 15 s. |
| `#` inside the value | The submit digit is empty, so `#` arrives inside the value: a value ending in `#` is a submitted answer (the `#` is stripped, `1#` is the answer "1"); a value without it ended on the 3 s inter-digit timeout and goes to the key buffer, never submitted on its own (like Twilio's partial answers). |
| `message` (speech) | Text becomes a speech message, accepted only to answer Get User Data (routed like Twilio: held while the challenge is not yet written). |
| `noUserInput` | The **10 s silence tick**: LiveHub sends it 10 s after playback ends with no input and repeats every 10 s (it replaces Twilio's `silence`). Idle call: hangs up at the first tick after 10 s of nothing queued or pending. A pending question is re-prompted (instruction + question as last spoken, with barge-in, partial keys dropped), at most 2 times, then hangs up. A pending menu keeps the call listening 60 s (the window starts with the 10 s this first tick ends), then hangs up. Held answers are flushed first. **While the session says `playing`**, a tick within 10 s of `lastOutgoingAt` is ignored (a tick posted just before our frame reached LiveHub); an older one means the frame was lost between drain and send, so the queue resumes. **On a hanging-up call** the tick re-sends the hangup, or the transfer when the session recorded `transferTo` (recovers a failed hang-up push). |
| `hangup` | Pushed when the flow hangs up or the call idles out. It **waits for playback**: LiveHub hangs up after the message it is playing. The session is marked `hangingUp` first, so later input routes nothing. |
| Push failure | A push that fails after the session marked a batch played puts the items back at the front of the queue; the next `playFinished` or `noUserInput` resumes it. A requeued hangup clears `hangingUp`, so a goodbye + hang up batch is still spoken before the call ends. Once requeued the error is logged, not thrown (a retried send would queue the same text twice); only when the requeue also fails is the push error rethrown. |
| Frozen workspace | `create` is 403. `activities` hang the call up (no input is routed); `refresh` and `disconnect` are still served. |

Realtime closes a socket with code **1011** when its open or drain fails or a send fails
(or is dropped), so LiveHub reconnects within about 0.1 s and the open task reruns; a
newer socket for the same conversation replaces the older one (close code 4000).
`requeueFront` on the link puts unsent frames back before any newer frame and publishes a
notify so whichever instance holds the socket drains them. Per conversation all sends run
on one promise chain: a reconnect's config and drain never interleave with a notify's drain.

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
- AudioCodes sessions also carry `playbackId` (the id of the batch on the line, stamped
  when a batch is played and compared on `playFinished`) and `dtmfCollect` (whether the
  LiveHub socket is in collect mode).

AudioCodes link (`packages/redis/src/voice-audiocodes-link.ts`), TTL **3600 s**:

- `voice:ac:conv:<conversationId>`: the conversation record (`workspaceId`, `tokenHash`),
  written on create and extended on `refresh`; the realtime upgrade authenticates against it.
- `voice:ac:out:<conversationId>`: the outbox list of frames. `push` is one transaction
  (`RPUSH` + `EXPIRE` + `PUBLISH`); `drain` is an atomic Lua read-and-delete, so a frame goes
  to one drainer; `requeueFront` puts frames back at the front.
- `voice:ac:notify`: pub/sub channel carrying the conversation id of every push. Every
  realtime instance subscribes; the one holding that conversation's socket drains.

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
| `connectAudioCodes` | `POST /v1/voice-channels/audiocodes` | `voice-channels:audiocodes` |
| `getAudioCodesEndpoint` | `GET /v1/voice-channels/audiocodes/endpoint` | `voice-channels:audiocodes-endpoint` |
| `regenerateAudioCodesToken` | `POST /v1/voice-channels/audiocodes/token` | `voice-channels:audiocodes-token` |

The UI calls the same functions (`features/integration-voice/lib/connect-twilio.ts`,
`lib/connect-audiocodes.ts`). `connectAudioCodes` returns `endpoint.token` only on the call that
mints the credential (later calls: `null`; `endpoint` is `null` when nothing connected and no
credential exists; otherwise the existing endpoint with `token: null`). `getAudioCodesEndpoint` never returns the token and is 404 until a number is
connected and again after the last AudioCodes number is disconnected. The private query
`voice.getAudioCodesEndpoint` (`GET /workspaces/{workspaceId}/voice/audiocodes/endpoint`) feeds the UI.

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
- Transfer call has no success/failure branches: the bot leaves the call when it hands the
  transfer to the provider and is not told whether the callee answered. On Twilio an
  unanswered or failed `<Dial>` ends the call; what LiveHub does after a failed transfer
  (no routing rule, busy callee) is not handled by the bot (unverified).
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

### Differences from Twilio (AudioCodes)

- A lone menu digit typed during a question is treated as the start of a collected value, so it
  selects its quick reply only after the 3 s inter-digit timeout; Twilio selects it after 1 s
  (5 s in answer mode).
- Speech during a message that is not part of a question is never delivered (session `bargeIn`
  is off; only question batches allow it), so speech cannot interrupt such a message.
- After a barge-in with nothing left to say, the first silence tick may come later than 10 s
  (POC: about 14 s with a 4 s timeout).
- Regenerating the token drops calls in progress (see AudioCodes setup): Bot API POSTs are
  re-verified against the current token, so live calls get 401 until LiveHub has the new
  one, and a pre-regenerate call cannot re-open its socket with it. Twilio has no such token.
- Collect mode turns on as soon as a question is about to be asked, possibly while the
  previous non-question message is still playing (the config takes effect at once). A menu
  key pressed during that tail is collected and waits the 3 s inter-digit timeout.
- If a socket on another realtime instance is half-open during a reconnect, a frame drained
  into it is lost. The 10 s `noUserInput` resume continues with the next batch, and a pending
  question is recovered by the re-prompt.
- The `callee` is logged at call start. On a real PSTN call to a LiveHub-bought number it is
  E.164 (`+19076158712`, observed 2026-12-01), which matches the inbox number by digits. Only
  that one format is observed (SIP trunk / BYOC numbers may differ). The LiveHub test button
  sends `"LiveHub"`, which only the single-inbox fallback covers. With two or more AudioCodes
  numbers an unmatched `callee` hangs up with the fallback line.
- A lone `#` with an empty key buffer submits nothing on AudioCodes (Twilio submits an empty
  answer).
- `refresh` and `disconnect` are served for a frozen workspace (activities hang the call up).
- There is no 4000-character split, hold cap or live-update gap: one batch is one message.
- The `/ws` routing must forward `Authorization` on the WebSocket upgrade (see AudioCodes
  setup; unverified in production).
