# TikTok personal channel

Connects a **personal TikTok account** (not a TikTok Business account; that is the `tiktok` channel) so its direct messages land in the Inbox and flows/AI can reply. It mirrors the Zalo personal channel (`docs/zalo-personal.md`).

**Unofficial.** It uses [`tca-js`](https://github.com/rice2411/tca-js) (pinned `0.5.0` in the `catalog:`), a TikTok Web DM client that is not a TikTok API. TikTok can change its web endpoints, block the session, or restrict an account that sends a lot of messages. The library is young (one maintainer) and talks to TikTok's Singapore (`-sg`) endpoints only.

## Pieces

| Where | What |
|---|---|
| `integrations/tiktok-personal` | Schema (auth, session, message payload), session encryption, error mapping, send/receive handlers. `./runtime` (listener, QR login) is Node-only and imported **only** by the worker. |
| `packages/database` `IntegrationTiktokPersonal` | One row per account: encrypted `auth`, `tiktokUserId` (unique), name/username/avatar, `lastError`, `inboxId`. |
| `packages/business/src/integration-tiktok-personal` | `integrationTiktokPersonalService` (connect from QR, reactivate, mark listening/expired, disconnect) and the Redis-backed QR login session (`tiktok-personal:qr:*`). |
| `apps/worker/src/tiktok-personal` | QR login job (low queue, `LowJobAction.tiktokPersonalQrLogin`), listener supervisor (Redis lease `tiktok-personal:listener:<id>`, backoff), message intake, old message sync (`history-sync.ts`). |
| `apps/builder/src/features/integration-tiktok-personal` | Public API (`/v1/tiktok-personal…`, scope `channels`), session-authed twin, settings page, QR dialog. |

## QR login

1. `tiktokPersonal.startQrLogin` (with `proxyUrls`, or `accountId` to re-scan through an account's stored proxies) stores a pending login and enqueues the worker job.
2. The worker picks the first working proxy, then opens TikTok's QR page in headless Chrome behind it (`CHROME_PATH`, Docker image installs `chromium`) and writes each QR (base64 PNG) to the login.
3. After the scan it logs in, reads the profile and the **ticket-guard keys** (required to send), encrypts the session (AAD `tiktokPersonal:<uid>`) and connects or renews the account.
4. Failures: `proxyFailed` (no proxy of the list works), `captchaRequired`, `verifyUnsupported`, `qrNotReady`, `browserMissing`, `ticketGuardMissing`, `channelDuplicated`, `channelLimitReached`, `unknown`.

### Identity check after the scan

A scan TikTok finds risky (new device or address, e.g. a proxy the account never used) is answered with `check_qrconnect` `error_code: 2135` instead of `confirmed`, and TikTok's page opens "Verify it's really you" (`#idv-web-root`): a code sent to the email or phone, the password, an authenticator code, or a passkey.

- The page signs and encrypts every call of the check (`POST /passport/aaas/authenticate/`; actions 1/2 SMS, 3/4 email, 5 password, 23 authenticator), so the worker never calls it: `TiktokQrVerifier` (`integrations/tiktok-personal/src/runtime/qr-verify.ts`) clicks and types in the page over CDP (`onPage` of the patched tca-js) and reads each outcome from TikTok's answer (the CORS preflight to the same URL has no body and is skipped). Once the check passes, the page retries the QR check, which reports `confirmed`.
- The login becomes `status: "verify"` with `verify.methods`; the person sends one step at a time with `tiktokPersonal.verifyQrLogin` (`choose`, `submit`, `resend`, `back`). Steps go through Redis (`tiktok-personal:qr-verify-command:<id>`, read once); a typed value is encrypted for the login (AAD `tiktokPersonal:qr-verify:<id>`), never stored with the login or logged. The login gets 10 minutes from the check.
- Opening an email or phone step makes TikTok send a code. TikTok limits sends: `error_code 7` ("Maximum number of attempts reached") shows as `tooManyAttempts`; wait (up to hours) before trying again.
- `2022` (captcha) fails the login as `captchaRequired`; any other error as `verifyUnsupported`. Passkeys cannot be done headless (`kind: "other"`).
- Tied to TikTok's markup (`pc-home-items`, `pc-<step>-input` / `-next-btn` / `-resend`, seen 2026-12); Chrome runs with `--lang=en-US` so labels are English. A changed page shows as `pageChanged`.

Concurrency: `TIKTOK_PERSONAL_QR_CONCURRENCY` (default 3). Each login runs its own Chrome.

## Proxies

TikTok holds a login from a foreign data centre for review ("unusual device or location") and the phone confirmation never completes, so **every account goes out through its own proxies** (required). Up to 10 forward proxies (`http(s)://user:pass@host:port`, they must accept `CONNECT`) in the account's country; the first working one is used, the rest are spares.

- Stored encrypted in `auth.proxy` (AAD `tiktokPersonal:proxy:<uid>`); `auth.proxyActive` is the index in use. A QR login holds them encrypted for the login (`tiktokPersonal:qr-proxy:<loginId>`) until the account is known, then the worker re-encrypts them for the account. URLs carry passwords: never logged, never returned (only host/port).
- Every call of the account uses the proxy in use: Chrome in the QR login (`--proxy-server`, credentials answered over the DevTools protocol), the session login, API calls, media and the message socket. tca-js has no proxy option: `patches/tca-js@0.5.0.patch` adds `TikTok({ fetch, wsAgent })` and `loginQR({ proxy })`. Bumping tca-js means redoing the patch.
- Chrome must not give the server's country away behind the proxy: it runs with `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` (`--proxy-server` carries TCP only, so WebRTC's STUN over UDP would reveal the server's own address — TikTok then placed a login behind a VN proxy in the server's country), and in the proxy's time zone (`TZ`, read through the proxy from ipinfo.io by `lookupTiktokProxyTimezone`; skipped when the lookup fails).
- Chrome must not look automated or contradict itself (the tca-js patch): `navigator.webdriver` is off (`--disable-blink-features=AutomationControlled`); one identity built from the real Chrome version (`chrome --version`) and the host's own OS fills the user agent, the client hints (Google Chrome brands) and `navigator.platform`; the screen is 1920×1080 (headless says 800×600 under a 1280×900 window); WebGL names a usual GPU instead of SwiftShader. Each login logs what the page sees (`TikTok QR login browser as the page sees it`), every passport answer, and, when the identity check does not show within 30 s, the page's visible text.
- `tiktokPersonal.testProxy` tests a list (CONNECT to `www.tiktok.com:443` + TLS, SSRF-guarded, 30/min); `startQrLogin` and `setProxy` refuse a list with a bad URL or no working proxy. `setProxy` checks the session through the new proxy.
- Failover: after every 3rd listener failure in a row the worker tests the list from the proxy in use onwards and moves to the first that answers; none working sets `lastError: proxy_unreachable` (the account stays active and keeps retrying). `reconnect` also picks a working one first.

## Messages

- Inbound: the listener receives messages; the source id is `clientMessageId || serverMessageId`, so the echo of our own send is deduplicated (`own:<clientMessageId>`, 10 min). Self messages from another device go through the echo path.
- A send needs `conversationId` **and** `conversationShortId`; both are stored in the conversation's `channelConversationId` as `<shortId>|<conversationId>`.
- Supported: text (split at 1000 chars) and images (one per message, JPEG/PNG up to 25 MB). Private images and stickers are downloaded, decrypted and stored. No buttons or quick replies.

### Message requests

A message from someone the account does not talk to yet is a *message request*: TikTok keeps it out of the normal inbox and its socket push (command 500) until the account replies, and the reply accepts it. The tca-js patch reads them over the `/v1/stranger/*` IM commands (`getStrangerConversations` = 1001, `getStrangerMessages` = 1002; their bodies sit one slot below the command, 1000 and 1001) and the socket's stranger push (command 1099, message in body slot 503). `runtime/message-requests.ts` reads the request list on connect and every 2 minutes and hands on messages from the last 24 hours (an old request the account left alone must not get an automatic reply, which would accept it). The inbox deduplicates by message id, so a restart reading them again is safe. A message TikTok's filter held back ("may violate Community Guidelines") never arrives.

## Old message sync

Imports the account's 1:1 chats with a message in the last **90 days** (the **500** most recent at most) into its inbox: a contact per person (name, `@username`, avatar from `getUsers`) and their messages at the original times. Group chats are skipped. It reuses the coexist history machinery like Zalo personal (`CoexistSyncRun`, channel `tiktokPersonal`, columns `coexistEnabled` / `coexistAiReadsSyncedHistory` on `IntegrationTiktokPersonal`) and writes through `bulkImportMessages`, so imported messages start no flow, keyword rule, AI reply, notification or realtime event, and a message already stored (same source id, `clientMessageId || serverMessageId` as live) is skipped. By default the AI ignores the synced history (`aiMarkerMessageId`).

**Where the history comes from.** Unlike Zalo, TikTok keeps DM history on its servers, so no phone confirmation is involved. `integrations/tiktok-personal/src/runtime/history.ts` pages TikTok Web's own calls through tca-js:

1. `getConversations(cursor)` (10 per page, each with its newest message), newest first. A conversation whose newest message is older than the cutoff is left out; paging stops at the first page with nothing in the window, at the last page, or at 500. A conversation id that does not name the owner and one peer (`0:1:<uid>:<uid>`) is a group chat and counts as skipped.
2. Per conversation, `getMessages(ref, { limit: 50, before })`, newest first, back to the cutoff; each page goes through `toTiktokPersonalPayload` (system notices and hidden commands dropped) and `toTiktokPersonalIncomingMessage` (photos and stickers copied like live ones), then is written. A `before` that does not move ends the conversation.
3. Every TikTok call waits 1 s first (`TIKTOK_HISTORY_PAUSE_MS`), so the account never fires calls back to back.
4. **Phone and email.** The sync also looks for a phone number or email the contact wrote, with the shared rule in `docs/contact-scan.md` ("Phone and email"). A chat whose contact still lacks one (one lookup per group of 20 chats) is read **past the 90 days**, up to 10 more pages, spending at most `TIKTOK_HISTORY_MAX_DISCOVERY_CALLS` extra `getMessages` calls in the whole run (500 chats × 10 pages, first come, newest chat first); the messages older than the window are only read, never stored. The workspace's target country reads a local number; a value is written only when the field is empty, also on a page with nothing to store. A read error past the window ends the look for that chat only (the import is complete); a dead session still fails the run.

Each imported conversation gets its `<shortId>|<conversationId>` stored on the DM (`conversationService.findOrCreate` with `channelConversationId`), so the inbox can reply to an imported chat right away.

**Why the listener drives it.** The run's strategy is `listener` (`coexistJobStrategies`), as for Zalo: the scheduler never picks it, and every supervisor sweep (`apps/worker/src/tiktok-personal/listener-supervisor.ts`) lists the claimable runs of the accounts it holds whose socket reported connected, then runs `runTiktokPersonalHistorySync` (`history-sync.ts`) for each, one at a time per account, through the account's proxy (`getTiktokApi`).

1. Claims the run (`claimRunWithNewToken`; every later write carries the claim token, so a run turned off or taken over stops writing). Gives up after 3 claims.
2. Lists the conversations (`currentStep: listing_conversations`), then imports them 20 at a time: profiles and contacts first, then each conversation's messages (`currentStep: receiving_messages`). Progress: `totalScan` = conversations found, `currentScan` = done.
3. Ends `succeeded`, or `partial`/`failed` from per-conversation failures.

The API's `run.phase` reads the run as `waiting_listener` / `listing` / `syncing` / `done`. TikTok refusing the session fails the run with `currentError: session_expired` (the builder offers a new QR scan). Any other error (proxy, network) hands the run back (`resetForRetry`); a listener that stops or a lost lease does so without spending an attempt. Messages already imported are skipped on the next try. Disconnecting the account or turning the sync off fails the live run.

Builder: the **Old messages** button on each account row, and the same dialog opened by itself right after a new account is connected by QR. Public API: `tiktokPersonal.getHistorySync` / `tiktokPersonal.setHistorySync` (`/v1/tiktok-personal/{id}/history-sync`).

## Session expiry

The listener checks the session every 10 minutes. When TikTok refuses it, the account goes to `needs_reauth` with `lastError: session_expired`; only a new QR login fixes it. `tiktokPersonal.reconnect` resumes with the stored session for any other stop.

## Env

`CHROME_PATH`, `TIKTOK_PERSONAL_QR_CONCURRENCY`, `TIKTOK_PERSONAL_MAX_LISTENERS` (200), `TIKTOK_PERSONAL_LISTENER_ENABLED` (true). See `.env.example`.

## Not included

Custom flow steps, broadcasts, contact filter field.
