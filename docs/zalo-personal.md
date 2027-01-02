# Zalo personal channel (`zaloPersonal`)

A personal Zalo account (a person's own Zalo, not a Zalo Official Account) used as an inbox. It is connected by scanning a QR code, like signing in to Zalo Web. Package: `integrations/zalo-personal` (`@chatbotx.io/integration-zalo-personal`), table `IntegrationZaloPersonal`. Public API: `zaloPersonal.*` (CLI: `chatbotx zalo-personal …`).

## Unofficial: read before shipping

Zalo has no API for personal accounts. The channel uses the community library [`zca-js`](https://github.com/RFS-ADRENO/zca-js) (MIT), which speaks Zalo Web's private protocol:

- Zalo can change that protocol at any time and break the channel. The version is pinned (`zca-js: 2.2.0` in the `pnpm-workspace.yaml` catalog); upgrade deliberately and test against a real account.
- Zalo restricts or locks accounts that send a lot, message strangers, send many friend requests or look up many phone numbers. Nothing here enforces a quota beyond Zalo's own refusals (mapped to `RATE_LIMITED`). That includes broadcasts (see [Broadcasts](#broadcasts)).
- Using an unofficial client may break Zalo's terms. That is a product decision, not a technical one.
- `zca-js` is patched (`patches/zca-js@2.2.0.patch`, applied by pnpm): the QR login presents itself as Zalo Web, and the listener emits every socket frame as `raw_frame` for the old message sync. Re-apply the patch on an upgrade.
- The old message sync runs Zalo's own sync crypto (a WebAssembly file from Zalo Web, see "Old message sync"), with the same caveats.

## What it does

| Area | Behavior |
|---|---|
| Connect | QR login driven by the worker (see below). Scanning an account the workspace already has renews its login on the same inbox. One account belongs to one workspace (`IntegrationZaloPersonal_zaloUserId_key`). |
| Receive | 1:1 chats only: group messages, recalls and the owner's own "My Cloud" notes are dropped. Text, photo (HD link preferred), GIF, video, voice, file, sticker (`[sticker]`), link and contact card (as text), location. Media is copied to storage; when that fails (too large: > 25 MB, or Zalo slow) the message keeps Zalo's CDN link instead of being lost. Photos Zalo stores as JPEG XL (`/jxl/….jxl`, which browsers do not show) are fetched as JPEG (`/jpg/….jpg`, as Zalo Web does; `lib/media-url.ts`). |
| Owner's own messages | Messages the owner types on the phone or desktop arrive as echoes (`messageType: outgoing`, `incomingMessageEcho` on the `low` queue). They show in the inbox and run "Page" keyword rules (the SmaxAI "Keywords → tin của chính chủ" trigger). Echoes of ChatbotX's own sends are dropped (see "Echo dedup"). |
| Send | Inbox, AI agents and flows: text (split at 2 000 characters), photos (albums of up to 10), GIF, files. Video and audio steps go out as files: Zalo Web's video message needs a thumbnail URL and its voice message a Zalo-hosted file. No buttons or quick replies. |
| Flow policy | `packages/flow-config/src/channel-rules/policies/zalo-personal.ts`: text ≤ 640 characters (the product's card limit), every media step `noButtons` (publish rejects a button instead of dropping it). |
| Typing | The `typing` step sends Zalo's typing event; a failure is only logged. |
| Profile | `contact.getProfile` reads the contact's name, avatar, phone and gender (`getUserInfo`). |
| Flow steps | `zaloPersonalFindUser` (Find/Add ZaloUser) and `zaloPersonalFriendRequest` (ZaloUser Request Friend), below. |
| Triggers | Welcome, default reply, keywords, tag and Bot API triggers are channel-agnostic and work as on any inbox. |

## Stored login

`IntegrationZaloPersonal.auth` is `{ authType: "custom", zaloUserId, session, proxy?, proxyActive? }`. `session` is the Zalo Web session (cookies, device id, user agent) encrypted with `encryptUtils` (AES-GCM, AAD `zaloPersonal:<zaloUserId>`, so a blob copied onto another account's row does not decrypt). It is never logged or returned by an API. `proxy`, when set, is the channel's own proxy list (`{ urls: [...] }`; a channel saved before lists existed holds `{ url }`, read as a list of one), encrypted the same way (AAD `zaloPersonal:proxy:<zaloUserId>`); `proxyActive` (not secret) is the index of the one in use. See "Proxy" below. The connect path records the authorization backup (`userService.recordConnectionAuthorization`, invariant 26). Disconnecting deletes the row and with it the session; the `Connection` row stays (`keep_row`) so a later scan revives it.

## QR login

1. `zaloPersonal.startQrLogin` (UI: the settings page dialog) checks channel visibility and creates a login in Redis (`zaloPersonalQrSessionStore`, 10-minute TTL), then queues a `zaloPersonalQrLogin` job on the `low` queue (`enqueueZaloPersonalQrLogin`; one attempt, since a retry would show a QR nobody asked for). A login mostly waits on a person, so each `low` process runs at most `ZALO_PERSONAL_QR_CONCURRENCY` at once and parks the next in the delayed set (5 s), keeping `low` slots free for receipts, echoes and media backfills. A new login in the workspace cancels the previous one.
2. The worker (`apps/worker/src/zalo-personal/qr-login.ts`) runs `zca-js` `loginQR` and writes each step: `qr` (base64 PNG, expires after about 100 s), `scanned`, then `connected` / `expired` / `declined` / `cancelled` / `failed` (`errorCode`: `channelDuplicated`, `channelLimitReached`, `qrNotReady`, `unknown`). It polls a cancel flag every 2 s and aborts on worker shutdown. A login never runs longer than 3 minutes, even when `zca-js` hangs before its first callback.
   A login still `pending` 60 s after it started will never get a QR (no `low` worker runs, or Zalo is unreachable from the worker): the next `getQrLogin` read ends it as `failed` / `qrNotReady` and sets the cancel flag, so the dialog and API pollers stop. If users see `qrNotReady`, check that the `low` worker runs (it hosts Zalo personal; also part of `core`/`standalone`) and that builder and worker share the same `REDIS_CACHE_URL`.
3. The client polls `zaloPersonal.getQrLogin` every 2–3 s. In the builder, start, poll, cancel and reconnect require the workspace `superAdmin` permission (the QR signs an account into the workspace).

## Listener supervisor

Zalo pushes nothing over HTTP: each connected account needs a live Zalo Web socket. `apps/worker/src/zalo-personal/listener-supervisor.ts` runs in every worker process that hosts Zalo personal: the `low` worker (`worker low`, and so `worker core` / `worker standalone`). There is no dedicated Zalo personal worker:

- Every 20 s it reads the accounts whose `Connection` is active, claims free ones with a Redis lease (`zalo-personal:listener:<id>`, 60 s, renewed each sweep, owner-checked renew/release) up to `ZALO_PERSONAL_MAX_LISTENERS` per process, and opens their sockets. Exactly one process holds an account: two sockets make Zalo close one, which would look like the user opening Zalo Web.
- It closes sockets of accounts that left the active set, restarts one whose login changed (a new QR scan), and drops one whose lease it lost.
- Socket ends:
  - `replaced` (close code 3000/3003: chat.zalo.me opened elsewhere) while the lease is still ours → `lastError: session_replaced` and the connection becomes `needs_reauth`, so no replica keeps retrying and kicking the user out. "Reconnect" (`zaloPersonal.reconnect`) checks the session with Zalo and makes it active again. If another replica holds the lease, it is our own takeover and nothing is marked.
  - a login Zalo refuses → `lastError: session_expired`, `needs_reauth`; only a new QR scan fixes it.
  - any other close → retried after 5 s, 30 s, 2 min, then every 5 min (and, with proxies, the proxy check below).
- After `stop()`, a reconnect the library starts on its own is closed at once (`zca-js` may retry a manual close).
- Messages are queued with job id `zalop-<zaloUserId>-<msgId>`: `incomingMessage` for the contact's, `incomingMessageEcho` for the owner's.

Env (`apps/worker/src/env.ts`): `ZALO_PERSONAL_QR_CONCURRENCY` (10 logins per `low` process), `ZALO_PERSONAL_MAX_LISTENERS` (200 per process; add replicas past it), `ZALO_PERSONAL_LISTENER_ENABLED` (true; false keeps a process from holding sockets).

### Proxy (a list per channel)

Each channel can have **its own** forward proxies, up to 10 in order of preference; there is no shared or per-workspace proxy (the old `ZALO_PERSONAL_PROXY_URL` is gone). The channel uses one at a time, `auth.proxyActive` of its list, so Zalo sees a single address; the others are spares. With proxies, every Zalo call of that account goes through the one in use: the stored-session logins and API calls (undici `fetch` with a `ProxyAgent`, passed as zca-js `polyfill`, since Node's own `fetch` ignores `agent`), the listener socket (`HttpsProxyAgent`, zca-js `agent`), old message sync, lookups, friend requests and a QR re-scan of that account. Without one, the server's own address. Code: `integrations/zalo-personal/src/lib/proxy.ts` (options, encryption, the list and `pickWorkingZaloProxy`) and `lib/proxy-check.ts` (the test and `findWorkingZaloAccountProxy`, Node-only, package subpath `./proxy-check`).

- **Old message sync needs it.** Zalo refuses the phone transfer from foreign (data-centre) addresses, so `setHistorySync` with `enabled: true` answers 409 `zaloPersonalProxyRequired` on a channel without a proxy. Removing the proxy stops a running sync, and the listener supervisor never starts a run on an account without a proxy (a run enabled before it waits until one is set).
- **Where it lives.** Encrypted in `auth.proxy`, not in a column: every path that hands the channel its auth (sends, flow steps, the listener, verification) carries it along. A QR re-scan keeps it (`replaceSession` merges the stored `proxy` and `proxyActive` into the new auth in SQL); `setProxy` changes only `auth.proxy` and `auth.proxyActive`, in one statement; `switchActiveProxy` changes only `auth.proxyActive`, and only while the stored list is still the one that was tested. No URL ever reaches a log, an error, Redis, job data or an API answer: the API shows `proxy: { host, port, hasAuth }` (the one in use) and `proxies: [{ host, port, hasAuth, active }]`. The authorization backup (`recordConnectionAuthorization`) holds the session only, never the proxy: a channel restored from it has no proxy until one is set again.
- **Format.** A forward proxy that accepts `CONNECT` (Squid, tinyproxy, 3proxy), reached directly: `http://user:pass@host:port` (`https://` only when the proxy itself speaks TLS). A website, a reverse proxy or a name proxied by Cloudflare answers `CONNECT` with 400.
- **Test** (`zaloPersonal.testProxy`, `proxyUrls` up to 10 or one `proxyUrl`, tested in parallel with a result per proxy; 30 proxy tests per minute per workspace, each proxy counted, shared with `setProxy` and `reconnect`): refuses an address that is or resolves to a private, loopback, link-local or metadata address (`blocked`, the shared `ssrf-guard`), then sends `CONNECT id.zalo.me:443` itself (undici loses a 407 behind a generic error) and completes a verified TLS handshake through the tunnel, within 10 s. Reasons: `invalidUrl`, `blocked`, `unreachable`, `authFailed` (407), `rejected`, `zaloUnreachable`, `timeout`. In the builder it is registered from the Node route handlers (`register-zalo-proxy-tester.ts`), never imported by the Edge-traced router graph (invariant 25).
- **Set** (`zaloPersonal.setProxy`, `proxyUrls`; the single `proxyUrl` still works, deprecated): tests every proxy. A malformed one or one on a private address (`invalidUrl`, `blocked`) fails the whole call, since the worker later connects to each without vetting it again; one that is merely down is kept as a spare. At least one must answer, and the first that does becomes the one in use. Then the stored login is checked with Zalo through it (`verifySession`), because Zalo may sign an account out when its address changes. Zalo accepts → saved; the listener sees the new fingerprint and reopens the socket through the proxy. Zalo refuses → the proxies are saved anyway, the account becomes `session_expired` and the call answers 409 `zaloPersonalSessionExpired`: a QR re-scan with `accountId` goes through the new proxy. Zalo unreachable → nothing saved (503).
- **A dead proxy: move to the next one.** The listener supervisor counts failures in a row (failed starts, dropped sockets). At every third (`PROXY_CHECK_AFTER_FAILURES`, a minute or more apart through the back-off) of an account with proxies, it tests the one in use, then each next one in order (wrapping round), and stops at the first that answers (`findWorkingZaloAccountProxy`). The one in use answers → nothing changes. Another answers → `switchActiveProxy` and the socket restarts at once through it (the fingerprint includes `proxyActive`; sends pick it up through their login cache key). Moving changes the account's address, so Zalo may sign it out: the listener then marks `session_expired` as for any address change.
- **All dead: stop, then retry on schedule.** None answers → the account stops with `lastError: proxy_unreachable` (`Connection` → `needs_reauth`, reason `verify_failed`), so no replica keeps retrying the socket. When `IntegrationZaloPersonal.proxyRetryMinutes` is set (5, 15, 30 or 60; 15 for every channel, new and existing, until changed; `null` = off), the supervisor takes the Redis slot `zalo-personal:proxy-retry:<id>` (`SET NX EX`, that many minutes) when it stops the account, and every sweep lists the stopped accounts with a retry (`listProxyRetryTargets`: `proxy_unreachable`, retry set, `Connection` still `needs_reauth`, so a paused or disconnected account is left alone). Whoever takes a free slot tests the list again; one answering → `switchActiveProxy` if needed and `reactivate`, and the next sweep opens the socket. The slot both spaces the retries and keeps them to one process across replicas; retries run beside the sweep, never inside it, and skip a blocked owner (`withBlockedOwnerGuard`). `zaloPersonal.setProxyRetry` changes the interval; a slot already taken keeps its time.
- **Reconnect.** `zaloPersonal.reconnect` (any `needs_reauth` but `session_expired`, which needs a QR scan) tests the list the same way first (rate limited like tests), moves to the first working proxy (`zaloPersonalProxyFailed` when none works), then checks the login and reactivates. The account also appears in the workspace's lost-connection dialog (`integrationService.findTokenRefreshErrorsByWorkspaceId`, channel `zaloPersonal`, error = the code), whose button opens `settings/channels/zaloPersonal?proxy=<id>`, the account's proxy dialog. Saving working proxies resumes it too (`reactivate`).
- **UI flow.** After a new account connects: "Sync old messages?" (says a proxy in Vietnam is needed and then carries all of the channel's messages) → Skip, or Sync → proxy dialog → old message sync dialog. A channel without a proxy asking for its old messages goes through the same steps. The proxy dialog has a text box with one proxy per line (Test shows a result per line; Save only after a test of exactly what is typed found one working and none refused), the saved list (`host:port`, the one in use marked, never a password), the retry interval (saved at once) and, when the account stopped, Reconnect. Each row shows the proxy in use and how many spares and has a Proxy button.
- **One Reconnect button.** A stopped account (`needs_reauth`) has a single **Reconnect** button (on its row, in the proxy dialog, and in the lost-connection dialog, which leads to the account list) instead of separate Reconnect and Scan QR buttons. It does what the reason needs (`useReconnectZaloPersonal`): `session_expired` opens the QR scan straight away (the stored login can not work); any other reason calls `zaloPersonal.reconnect`. A login Zalo refuses there opens the QR scan too, and no working proxy opens the proxy dialog. The public API keeps `reconnect` and `startQrLogin` separate.
- **Media downloads** for outgoing messages still go out from the server (`guardedGet`), not through the proxy: they fetch the workspace's own files, not Zalo.

## Sending and echo dedup

Any worker process can send: it logs in with the stored session over HTTP (cached per process for 10 minutes, keyed by the session's IV so a new scan is picked up; a failed login is never cached) and does not touch the listener socket. A login Zalo refuses marks the connection offline (`authStore.markOffline`). Media for outgoing messages is downloaded through the SSRF-vetted `guardedGet` (no private addresses, every redirect re-checked, ≤ 25 MB) because Zalo Web uploads bytes, not URLs.

**Non-image uploads need the listener.** Zalo Web uploads a video, voice clip or any other file in two steps: the HTTP upload answers with a `fileId`, and the file's URL arrives later as a `file_done` event (cmd 601) on the account's socket. `zca-js` waits for that event on the API that uploaded, which in a send process has no socket (Zalo allows one per account, and the listener holds it). So the listener stores every `file_done` in the integration's ephemeral store (`upload-done:<fileId>`, 10 minutes, written through `buildIntegrationEphemeralStore`), and the send polls it every second and hands it to its waiting upload (`withUploadRelay`, `lib/upload-relay.ts`). A send gives up after 90 seconds with a non-retryable error naming the listener, instead of hanging: an account whose listener is not connected can send text and photos but not files. Photos and GIFs answer in the HTTP response and do not wait.

Every message ID a send returns is stored for 10 minutes (`ctx.ephemeral`, key `own:<msgId>`). The receive path drops an echo with a stored ID before it downloads anything. An echo that wins the race is still deduplicated by its `sourceId` and `isEchoOfOwnSend`.

## Old message sync

Imports the account's 1:1 chats of the last 90 days into its inbox: a contact per person (name and avatar from `getUserInfo`) and their messages at the original times. Group chats are skipped. It reuses the coexist history machinery (`CoexistSyncRun`, channel `zaloPersonal`, columns `coexistEnabled` / `coexistAiReadsSyncedHistory` on `IntegrationZaloPersonal`) and writes through `bulkImportMessages`, so imported messages start no flow, keyword rule, AI reply, notification or realtime event, and a message already stored (same `sourceId`) is skipped. By default the AI ignores the synced history (`aiMarkerMessageId`), as for Messenger.

**Where the history comes from.** Zalo keeps 1:1 history on the phone, not on its servers: `requestOldMessages` (cmd 510) only replays the offline queue of this socket and returns nothing old. The sync does what Zalo Web's "Đồng bộ tin nhắn" does (its "sync v2"), in `integrations/zalo-personal/src/runtime/phone-sync/`:

1. Over the account's socket, a request (cmd 590) carries this device's identity key and a fresh ephemeral key, the kind of data (`conversation` or `message`), and the queries (`partition`, `from`/`to` in ms, `limit`). A `transfer_after_login` one-time key (the QR login's "Đồng bộ tin nhắn sang thiết bị này" box) is passed as `tempKey` when Zalo sent one in the last 10 minutes.
2. Zalo reports the phone with `transfer_sync2` control events (cmd 601): `transfer_status` (`3` waiting for the user to tap "Đồng bộ ngay", `4`/`5` confirmed, `1` active, `2` idle → woken with cmd 592, `6`–`10` refused, busy, low storage, logged out), then `upload_batch` per batch (`syncId`, `idx`, `isLast`, `msgUrl`, `batchType`).
3. Each batch is a file on Zalo's CDN (no credentials): `[uint32 length][chunk]…`. The first batch (`batchType` 2) carries the session key; every chunk is decrypted, zstd-decompressed (`node:zlib`) and decoded as protobuf (`Sync2.Conversation` / `Sync2.Message`, `proto.ts`). Batches are handled strictly in order. cmd 591 ends the session.
4. People are named by Zalo "global ids"; `GET {profile}/api/gid/decrypt` turns them into uids (`ids.ts`).

The decryption is Zalo's own WebAssembly build (`libzproto_wasm_bg.5ea0fb2c9af4a45bc7882b71307b6f83.wasm`, embedded in `zproto-wasm.ts` with its SHA-256) behind a typed port of its glue (`zproto.ts`). If Zalo changes the protocol, refresh both together from Zalo Web's `sync-v2-worker` bundle; `__tests__/phone-sync.test.ts` plays the phone's side with the same library. The zca-js patch (`patches/zca-js@2.2.0.patch`) adds the `raw_frame` event the channel reads. It leaves the QR login as zca-js ships it (`continue=https://zalo.me/pc`): a Zalo Web login (`continue=https://chat.zalo.me/`) is scanned but the phone never offers the confirm button, so the dialog goes "Scanned" → "The QR code expired" and no account can connect (seen on 2026-12-03, from Vietnamese addresses too).

**Why the listener drives it.** Zalo allows one socket per account and the listener holds it. So the run's strategy is `listener` (`coexistJobStrategies`): `pickDueRuns` never picks it (`excludeChannels`), and every supervisor sweep lists the claimable runs of the accounts it holds and connected (`findClaimableRunsForIntegrations`), then runs `runZaloPersonalHistorySync` (`apps/worker/src/zalo-personal/history-sync.ts`) for each, one at a time per account:

1. Claims the run (`claimRunWithNewToken`; every later write carries the claim token, so a run turned off or taken over stops writing). Gives up after `ZALO_HISTORY_MAX_ATTEMPTS` (3) claims.
2. Asks the phone for its chat list in the window, keeps the 1:1 chats Zalo can name (`totalScan`; the others count as skipped).
3. Asks for their messages, 30 chats per request (Zalo Web's cap), and writes each batch (contacts, then each chat). The phone may ask the user to confirm again for each request. Each chat's plain-text messages the contact wrote (not the owner's) are also read for a phone number or email with the shared rule (`docs/contact-scan.md`, "Phone and email"), newest first, and filled only into an empty field with the workspace's target country. Zalo sends only the 90 days, so nothing older is read; a chat that arrives in several batches keeps what it already found.
4. Ends `succeeded` (or `partial`/`failed` from the per-chat failures).

`currentStep` follows the phone (`phone_requested`, `phone_waiting_confirm`, `phone_receiving`); the API's `run.phase` reads it as `waiting_listener` / `waiting_phone` / `syncing` / `done`, and the builder shows "Mở Zalo App bấm Đồng bộ ngay" while it waits. A refusal or silence from the phone fails the run with `currentError: phone:<reason>` (`rejected`, `phone_busy`, `phone_low_storage`, `phone_logged_out`, `confirm_timeout` after 5 minutes, `batch_timeout` after a minute of phone silence or 3 idle minutes — the time spent downloading and writing a batch on our side never counts, `transfer_error` when the phone or Zalo reports a failed batch); the builder shows each as a sentence. A failed download or write on our side (`local_error`: a database blip, a CDN error) is retried, not blamed on the phone. Batch files are fetched through the SSRF-vetted `guardedGet` and read with a size cap. The owner's own "My Cloud" chat is never imported. A listener that stops or a lost lease hands the run back (`resetForRetry`) without spending one of its 3 attempts; the next holder starts it again (messages already imported are skipped). `setHistorySync` answers 409 `coexistContactImportRunning` while a contact import holds the inbox, and keeps the stored `aiReadsSyncedHistory` when the caller leaves it out. Disconnecting the account or turning the sync off fails the live run.

Media in old messages is copied like live media (`toZaloPersonalIncomingMessage`, four at a time). Zalo's CDN deletes photos and files after a few weeks, before the 90 days are up: media Zalo answers 404 for (every link, the thumbnail included) becomes the text `[Ảnh đã hết hạn trên Zalo]` (or video, voice, file). Zalo Web itself only syncs the last few days.

Builder: the **Old messages** button on each account row, and a prompt right after a new account is connected by QR.

## Flow steps

- **Find/Add ZaloUser** (`zaloPersonalFindUser`): looks a phone number (variables allowed) up with the chosen account, or the conversation's own one when `inboxId` is null. Success = a Zalo user uses the number; error = nobody does, the number is not valid, there is no account, or Zalo refused. On success it optionally saves the user's Zalo ID, name and avatar to custom fields of the contact running the flow, creates the user as a contact of the account's inbox (`integrationZaloPersonalService.findOrCreateContact`, source `direct`), sends a friend request, and sends a text message (`sendMessage` + `message`, ≤ 2 000 characters). A failing extra never changes the branch.
  - **Send a message** is how a contact from another channel (say Messenger, who left a phone number) is reached on Zalo: the flow runs on the Messenger conversation, so pick the account in `inboxId`. The step creates the found user's contact (as `createContact` does: a separate contact, not merged with the one running the flow), then sends the text into that contact's own conversation through `messageService.createOutgoing` with `sendFrom: "api"`, as order notifications do: it shows in the Inbox, and a send Zalo refuses is removed and logged to the Error Log. Variables are filled from the contact running the flow. The friend request, when on, goes first. `result.messageSent` says whether the message was queued. Steps saved before these fields existed read them as `false` / `""`. Messaging a stranger is what Zalo locks accounts for most, and Zalo may refuse it.
- **ZaloUser Request Friend** (`zaloPersonalFriendRequest`): from the conversation's account, to the current contact or to another Zalo user ID (variables allowed), with a required greeting (≤ 150 characters). Runs only on a Zalo personal conversation.

The three field IDs are registered as `customField` references (`reference-fields.ts`), so templates and flow import remap them.

## Inbox: Create Appointment

The composer's **Create Appointment** button (and `appointments.createInboxBookingLink` with `send=true`) sends the booking prompt and the link **in the text** (`prompt\nlink`), since a personal account has no URL button. The channel policy declares this with `linkButtonsInText: true`; `sendInboxBookingLink` reads it, and any other channel keeps the URL button. The text goes out through the direct-message split (2,000 characters), so the tokenised link (under 900 characters) is never cut.

## Broadcasts

A broadcast can be sent from one or more personal Zalo accounts (channel `zaloPersonal`, subaction `zaloPersonalAllContacts`, flow only: there are no templates). The audience rules are the same as every channel's (`docs/broadcasts.md`): by default only contacts who already have a direct chat with the account, with no 24-hour window.

- **Send rate.** Like every channel: the broadcast's **Messages per minute**, else `BROADCAST_DEFAULT_SEND_RATE_PER_MINUTE` (500), shared by all its accounts. There is no lower ceiling for this channel; a high rate on a personal account risks Zalo locking it, so set a low one.
- **Strangers.** A **Last interaction** → **Has no value** condition also reaches contacts of the account who never wrote to it (for example ones made by Find/Add ZaloUser). Messaging strangers is what Zalo locks accounts for most; Zalo may also refuse the message, which shows as failed.
- A send needs the account's session to be signed in; while it is signed out, sends fail and show as failed in the statistics.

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
| `testProxy` | `POST /v1/zalo-personal/proxy-tests` |
| `setProxy` | `PUT /v1/zalo-personal/{id}/proxy` |
| `setProxyRetry` | `PUT /v1/zalo-personal/{id}/proxy-retry` |

Proxy: `testProxy` is `POST /v1/zalo-personal/proxy-tests` (`proxyUrls` or `proxyUrl`; `results` per proxy), `setProxy` is `PUT /v1/zalo-personal/{id}/proxy` (`proxyUrls` or the deprecated `proxyUrl`; errors `zaloPersonalProxyFailed` 400, `tooManyRequests` 429, plus Zalo's below), `setProxyRetry` is `PUT /v1/zalo-personal/{id}/proxy-retry` (`retryAfterMinutes`: 5, 15, 30, 60 or `null`); `reconnect` can also answer `zaloPersonalProxyFailed` and `tooManyRequests`; `startQrLogin` takes `accountId` to re-scan an account through its proxy; `list`/`get` return `proxy` (the one in use), `proxies`, `proxyRetryMinutes` and `lastError: proxy_unreachable`.

Zalo's refusals map to `zaloPersonalSessionExpired` (409), `zaloPersonalRateLimited` (429), `zaloPersonalUnavailable` (503) and `zaloPersonalRequestFailed` (400). The generic `POST /v1/connections` refuses this provider (`connectionWrongStrategy`): a QR scan is the only way in.

## Deploy

1. Apply the migration `20261201074459_add_integration_zalo_personal` (creates `IntegrationZaloPersonal`).
2. Deploy the `low` worker: it runs the QR logins (`low` jobs) and the listener supervisor (`apps/worker/src/zalo-personal/start.ts`, started from `low/worker.ts`, the way `leaderboard/` is), so no extra container is needed. Each `low` replica holds up to `ZALO_PERSONAL_MAX_LISTENERS` sockets; give its container memory for them, or set `ZALO_PERSONAL_LISTENER_ENABLED=false` on replicas that should hold none.
3. Deploy the builder.
4. Per-channel proxy (no migration: it lives in `auth`): deploy the worker and the builder together, then remove `ZALO_PERSONAL_PROXY_URL` from every environment; it is no longer read. Accounts connected while it was set now reach Zalo from the server's own address until someone sets their proxy; Zalo may sign some out (scan again), and old message sync waits for a proxy.
5. Proxy lists and retry: apply `20261217015937_add_zalo_personal_proxy_retry` (adds `proxyRetryMinutes integer DEFAULT 15`: existing channels get 15, a metadata-only change) before the worker and builder that read it. Stored single proxies need no migration: they read as a list of one. Deploy the worker with or before the builder: an older worker cannot read a list saved by the new builder (its decrypt refuses the new shape, so that account's logins fail until the worker is updated).
6. Old message sync: apply `20261202102210_add_zalo_personal_history_sync` (adds `zaloPersonal` to the `coexistChannel` enum and the two `coexist*` columns) before the worker and builder that use it.

## Not supported (yet)

Group chats, sending stickers or voice messages, message recalls and reactions, buttons and quick replies, Bot API triggers specific to Zalo personal, old group chat history.
