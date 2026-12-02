# Zalo personal channel (`zaloPersonal`)

A personal Zalo account (a person's own Zalo, not a Zalo Official Account) used as an inbox. It is connected by scanning a QR code, like signing in to Zalo Web. Package: `integrations/zalo-personal` (`@chatbotx.io/integration-zalo-personal`), table `IntegrationZaloPersonal`. Public API: `zaloPersonal.*` (CLI: `chatbotx zalo-personal …`).

## Unofficial: read before shipping

Zalo has no API for personal accounts. The channel uses the community library [`zca-js`](https://github.com/RFS-ADRENO/zca-js) (MIT), which speaks Zalo Web's private protocol:

- Zalo can change that protocol at any time and break the channel. The version is pinned (`zca-js: 2.2.0` in the `pnpm-workspace.yaml` catalog); upgrade deliberately and test against a real account.
- Zalo restricts or locks accounts that send a lot, message strangers, send many friend requests or look up many phone numbers. Nothing here enforces a quota beyond Zalo's own refusals (mapped to `RATE_LIMITED`). Broadcasts are deliberately not offered for this channel.
- Using an unofficial client may break Zalo's terms. That is a product decision, not a technical one.

## What it does

| Area | Behavior |
|---|---|
| Connect | QR login driven by the worker (see below). Scanning an account the workspace already has renews its login on the same inbox. One account belongs to one workspace (`IntegrationZaloPersonal_zaloUserId_key`). |
| Receive | 1:1 chats only: group messages, recalls and the owner's own "My Cloud" notes are dropped. Text, photo (HD link preferred), GIF, video, voice, file, sticker (`[sticker]`), link and contact card (as text), location. Media is copied to storage; when that fails (too large: > 25 MB, or Zalo slow) the message keeps Zalo's CDN link instead of being lost. |
| Owner's own messages | Messages the owner types on the phone or desktop arrive as echoes (`messageType: outgoing`, `incomingMessageEcho` on the `low` queue). They show in the inbox and run "Page" keyword rules (the SmaxAI "Keywords → tin của chính chủ" trigger). Echoes of ChatbotX's own sends are dropped (see "Echo dedup"). |
| Send | Inbox, AI agents and flows: text (split at 2 000 characters), photos (albums of up to 10), GIF, files. Video and audio steps go out as files: Zalo Web's video message needs a thumbnail URL and its voice message a Zalo-hosted file. No buttons or quick replies. |
| Flow policy | `packages/flow-config/src/channel-rules/policies/zalo-personal.ts`: text ≤ 640 characters (the product's card limit), every media step `noButtons` (publish rejects a button instead of dropping it). |
| Typing | The `typing` step sends Zalo's typing event; a failure is only logged. |
| Profile | `contact.getProfile` reads the contact's name, avatar, phone and gender (`getUserInfo`). |
| Flow steps | `zaloPersonalFindUser` (Find/Add ZaloUser) and `zaloPersonalFriendRequest` (ZaloUser Request Friend), below. |
| Triggers | Welcome, default reply, keywords, tag and Bot API triggers are channel-agnostic and work as on any inbox. |

## Stored login

`IntegrationZaloPersonal.auth` is `{ authType: "custom", zaloUserId, session }`. `session` is the Zalo Web session (cookies, device id, user agent) encrypted with `encryptUtils` (AES-GCM, AAD `zaloPersonal:<zaloUserId>`, so a blob copied onto another account's row does not decrypt). It is never logged or returned by an API. The connect path records the authorization backup (`userService.recordConnectionAuthorization`, invariant 26). Disconnecting deletes the row and with it the session; the `Connection` row stays (`keep_row`) so a later scan revives it.

## QR login

1. `zaloPersonal.startQrLogin` (UI: the settings page dialog) checks channel visibility and creates a login in Redis (`zaloPersonalQrSessionStore`, 10-minute TTL), then queues `qrLogin` on the dedicated `zaloPersonal` queue (one attempt; a retry would show a QR nobody asked for). A new login in the workspace cancels the previous one.
2. The worker (`apps/worker/src/zalo-personal/qr-login.ts`) runs `zca-js` `loginQR` and writes each step: `qr` (base64 PNG, expires after about 100 s), `scanned`, then `connected` / `expired` / `declined` / `cancelled` / `failed` (`errorCode`: `channelDuplicated`, `channelLimitReached`, `qrNotReady`, `unknown`). It polls a cancel flag every 2 s and aborts on worker shutdown. A login never runs longer than 3 minutes, even when `zca-js` hangs before its first callback.
   A login still `pending` 60 s after it started will never get a QR (no worker consumes the `zaloPersonal` queue, or Zalo is unreachable from the worker): the next `getQrLogin` read ends it as `failed` / `qrNotReady` and sets the cancel flag, so the dialog and API pollers stop. If users see `qrNotReady`, check that the `low` worker runs (it hosts Zalo personal; also part of `core`/`standalone`) and that builder and worker share the same `REDIS_CACHE_URL`.
3. The client polls `zaloPersonal.getQrLogin` every 2–3 s. In the builder, start, poll, cancel and reconnect require the workspace `superAdmin` permission (the QR signs an account into the workspace).

## Listener supervisor

Zalo pushes nothing over HTTP: each connected account needs a live Zalo Web socket. `apps/worker/src/zalo-personal/listener-supervisor.ts` runs in every worker process that hosts Zalo personal: the `low` worker (`worker low`, and so `worker core` / `worker standalone`), or the optional dedicated `worker zalo-personal`:

- Every 20 s it reads the accounts whose `Connection` is active, claims free ones with a Redis lease (`zalo-personal:listener:<id>`, 60 s, renewed each sweep, owner-checked renew/release) up to `ZALO_PERSONAL_MAX_LISTENERS` per process, and opens their sockets. Exactly one process holds an account: two sockets make Zalo close one, which would look like the user opening Zalo Web.
- It closes sockets of accounts that left the active set, restarts one whose login changed (a new QR scan), and drops one whose lease it lost.
- Socket ends:
  - `replaced` (close code 3000/3003: chat.zalo.me opened elsewhere) while the lease is still ours → `lastError: session_replaced` and the connection becomes `needs_reauth`, so no replica keeps retrying and kicking the user out. "Reconnect" (`zaloPersonal.reconnect`) checks the session with Zalo and makes it active again. If another replica holds the lease, it is our own takeover and nothing is marked.
  - a login Zalo refuses → `lastError: session_expired`, `needs_reauth`; only a new QR scan fixes it.
  - any other close → retried after 5 s, 30 s, 2 min, then every 5 min.
- After `stop()`, a reconnect the library starts on its own is closed at once (`zca-js` may retry a manual close).
- Messages are queued with job id `zalop-<zaloUserId>-<msgId>`: `incomingMessage` for the contact's, `incomingMessageEcho` for the owner's.

Env (`apps/worker/src/env.ts`): `ZALO_PERSONAL_QR_CONCURRENCY` (20), `ZALO_PERSONAL_MAX_LISTENERS` (200 per process; add replicas past it), `ZALO_PERSONAL_LISTENER_ENABLED` (true; false keeps a process from holding sockets).

## Sending and echo dedup

Any worker process can send: it logs in with the stored session over HTTP (cached per process for 10 minutes, keyed by the session's IV so a new scan is picked up; a failed login is never cached) and does not touch the listener socket. A login Zalo refuses marks the connection offline (`authStore.markOffline`). Media for outgoing messages is downloaded through the SSRF-vetted `guardedGet` (no private addresses, every redirect re-checked, ≤ 25 MB) because Zalo Web uploads bytes, not URLs.

**Non-image uploads need the listener.** Zalo Web uploads a video, voice clip or any other file in two steps: the HTTP upload answers with a `fileId`, and the file's URL arrives later as a `file_done` event (cmd 601) on the account's socket. `zca-js` waits for that event on the API that uploaded, which in a send process has no socket (Zalo allows one per account, and the listener holds it). So the listener stores every `file_done` in the integration's ephemeral store (`upload-done:<fileId>`, 10 minutes, written through `buildIntegrationEphemeralStore`), and the send polls it every second and hands it to its waiting upload (`withUploadRelay`, `lib/upload-relay.ts`). A send gives up after 90 seconds with a non-retryable error naming the listener, instead of hanging: an account whose listener is not connected can send text and photos but not files. Photos and GIFs answer in the HTTP response and do not wait.

Every message ID a send returns is stored for 10 minutes (`ctx.ephemeral`, key `own:<msgId>`). The receive path drops an echo with a stored ID before it downloads anything. An echo that wins the race is still deduplicated by its `sourceId` and `isEchoOfOwnSend`.

## Old message sync

Imports the account's 1:1 chats of the last 90 days into its inbox: a contact per person (name and avatar from `getUserInfo`, falling back to the name on their messages) and their messages at the original times. Group chats are skipped. It reuses the coexist history machinery (`CoexistSyncRun`, channel `zaloPersonal`, columns `coexistEnabled` / `coexistAiReadsSyncedHistory` on `IntegrationZaloPersonal`) and writes through `bulkImportMessages`, so imported messages start no flow, keyword rule, AI reply, notification or realtime event, and a message already stored (same `sourceId`) is skipped. By default the AI ignores the synced history (`aiMarkerMessageId`), as for Messenger.

**Why the listener drives it.** Zalo hands old messages out only on the account's socket (`requestOldMessages`, cmd 510, answered by `old_messages`), and the listener holds the only socket. So the run's strategy is `listener` (`coexistJobStrategies`): `pickDueRuns` never picks it (`excludeChannels`), and every supervisor sweep lists the claimable runs of the accounts it holds and connected (`findClaimableRunsForIntegrations`), then runs `runZaloPersonalHistorySync` (`apps/worker/src/zalo-personal/history-sync.ts`) for each, one at a time per account:

1. Claims the run (`claimRunWithNewToken`; every later write carries the claim token, so a run turned off or taken over stops writing).
2. Asks for a page (`handle.requestHistory(cursor)`, 30 s timeout). Zalo returns recent messages of every chat mixed; the cursor of the next request is the oldest message id of the page (group messages count, so a page of only groups still moves back).
3. Writes the page (contacts, then each chat), stores the cursor in `resumeCursor` and the counters, waits 2 s, and asks again.
4. Ends `succeeded` (or `partial`/`failed` from the per-chat failures) on an empty page, a page older than 90 days, a page that did not move back, or after 200 pages.

A listener that stops, a lost lease, or a request Zalo does not answer hands the run back (`resetForRetry`: `init`, cursor kept); the next process to hold the connected account resumes it. Disconnecting the account or turning the sync off fails the live run.

Media in old messages is copied like live media (`toZaloPersonalIncomingMessage`, four at a time); a link Zalo no longer serves keeps the message with the Zalo link.

**Unverified.** How much Zalo returns per page, whether `lastId` pages back, and how far back it goes are not documented. Measure it on a test account before relying on it: stop that account's listener, then `pnpm --filter worker probe:zalo-history <zaloUserId> [maxPages]` (read-only). Tune `ZALO_HISTORY_WINDOW_MS`, `ZALO_HISTORY_MAX_PAGES` and `ZALO_HISTORY_PAGE_PAUSE_MS` from what it shows.

Builder: the **Old messages** button on each account row, and a prompt right after a new account is connected by QR.

## Flow steps

- **Find/Add ZaloUser** (`zaloPersonalFindUser`): looks a phone number (variables allowed) up with the chosen account, or the conversation's own one when `inboxId` is null. Success = a Zalo user uses the number; error = nobody does, the number is not valid, there is no account, or Zalo refused. On success it optionally saves the user's Zalo ID, name and avatar to custom fields of the contact running the flow, creates the user as a contact of the account's inbox (`integrationZaloPersonalService.findOrCreateContact`, source `direct`), and sends a friend request. A failing extra never changes the branch.
- **ZaloUser Request Friend** (`zaloPersonalFriendRequest`): from the conversation's account, to the current contact or to another Zalo user ID (variables allowed), with a required greeting (≤ 150 characters). Runs only on a Zalo personal conversation.

The three field IDs are registered as `customField` references (`reference-fields.ts`), so templates and flow import remap them.

## Public API

| Operation | Route |
|---|---|
| `startQrLogin` | `POST /v1/zalo-personal/qr-logins` |
| `getQrLogin` | `GET /v1/zalo-personal/qr-logins/{id}` |
| `cancelQrLogin` | `POST /v1/zalo-personal/qr-logins/{id}/cancel` |
| `list`, `get` | `GET /v1/zalo-personal`, `GET /v1/zalo-personal/{id}` |
| `reconnect` | `POST /v1/zalo-personal/{id}/reconnect` |
| `delete` | `DELETE /v1/zalo-personal/{id}` |
| `findUser` | `POST /v1/zalo-personal/{id}/find-user` |
| `sendFriendRequest` | `POST /v1/zalo-personal/{id}/friend-requests` |
| `getHistorySync`, `setHistorySync` | `GET`/`PUT /v1/zalo-personal/{id}/history-sync` |

Zalo's refusals map to `zaloPersonalSessionExpired` (409), `zaloPersonalRateLimited` (429), `zaloPersonalUnavailable` (503) and `zaloPersonalRequestFailed` (400). The generic `POST /v1/connections` refuses this provider (`connectionWrongStrategy`): a QR scan is the only way in.

## Deploy

1. Apply the migration `20261201074459_add_integration_zalo_personal` (creates `IntegrationZaloPersonal`).
2. Deploy the `low` worker: it hosts the `zaloPersonal` QR-login queue and the listener supervisor (`apps/worker/src/zalo-personal/start.ts`, started from `low/worker.ts`), so no extra container is needed. Each `low` replica holds up to `ZALO_PERSONAL_MAX_LISTENERS` sockets; give its container memory for them, or set `ZALO_PERSONAL_LISTENER_ENABLED=false` on replicas that should hold none. `worker zalo-personal` still exists for a deployment that wants Zalo in its own process; never import it next to `low` in one process.
3. Deploy the builder.
4. Old message sync: apply `20261202102210_add_zalo_personal_history_sync` (adds `zaloPersonal` to the `coexistChannel` enum and the two `coexist*` columns) before the worker and builder that use it.

## Not supported (yet)

Group chats, sending stickers or voice messages, message recalls and reactions, broadcasts, buttons and quick replies, Bot API triggers specific to Zalo personal, old group chat history.
