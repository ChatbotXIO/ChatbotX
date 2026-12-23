# TikTok personal channel

Connects a **personal TikTok account** (not a TikTok Business account; that is the `tiktok` channel) so its direct messages land in the Inbox and flows/AI can reply. It mirrors the Zalo personal channel (`docs/zalo-personal.md`).

**Unofficial.** It uses [`tca-js`](https://github.com/rice2411/tca-js) (pinned `0.5.0` in the `catalog:`), a TikTok Web DM client that is not a TikTok API. TikTok can change its web endpoints, block the session, or restrict an account that sends a lot of messages. The library is young (one maintainer) and talks to TikTok's Singapore (`-sg`) endpoints only.

## Pieces

| Where | What |
|---|---|
| `integrations/tiktok-personal` | Schema (auth, session, message payload), session encryption, error mapping, send/receive handlers. `./runtime` (listener, QR login) is Node-only and imported **only** by the worker. |
| `packages/database` `IntegrationTiktokPersonal` | One row per account: encrypted `auth`, `tiktokUserId` (unique), name/username/avatar, `lastError`, `inboxId`. |
| `packages/business/src/integration-tiktok-personal` | `integrationTiktokPersonalService` (connect from QR, reactivate, mark listening/expired, disconnect) and the Redis-backed QR login session (`tiktok-personal:qr:*`). |
| `apps/worker/src/tiktok-personal` | QR login job (low queue, `LowJobAction.tiktokPersonalQrLogin`), listener supervisor (Redis lease `tiktok-personal:listener:<id>`, backoff), message intake. |
| `apps/builder/src/features/integration-tiktok-personal` | Public API (`/v1/tiktok-personal…`, scope `channels`), session-authed twin, settings page, QR dialog. |

## QR login

1. `tiktokPersonal.startQrLogin` stores a pending login and enqueues the worker job.
2. The worker opens TikTok's QR page in headless Chrome (`CHROME_PATH`, Docker image installs `chromium`) and writes each QR (base64 PNG) to the login.
3. After the scan it logs in, reads the profile and the **ticket-guard keys** (required to send), encrypts the session (AAD `tiktokPersonal:<uid>`) and connects or renews the account.
4. Failures: `qrNotReady`, `browserMissing`, `ticketGuardMissing`, `channelDuplicated`, `channelLimitReached`, `unknown`.

Concurrency: `TIKTOK_PERSONAL_QR_CONCURRENCY` (default 3). Each login runs its own Chrome.

## Messages

- Inbound: the listener receives messages; the source id is `clientMessageId || serverMessageId`, so the echo of our own send is deduplicated (`own:<clientMessageId>`, 10 min). Self messages from another device go through the echo path.
- A send needs `conversationId` **and** `conversationShortId`; both are stored in the conversation's `channelConversationId` as `<shortId>|<conversationId>`.
- Supported: text (split at 1000 chars) and images (one per message, JPEG/PNG up to 25 MB). Private images and stickers are downloaded, decrypted and stored. No buttons or quick replies.

## Session expiry

The listener checks the session every 10 minutes. When TikTok refuses it, the account goes to `needs_reauth` with `lastError: session_expired`; only a new QR login fixes it. `tiktokPersonal.reconnect` resumes with the stored session for any other stop.

## Env

`CHROME_PATH`, `TIKTOK_PERSONAL_QR_CONCURRENCY`, `TIKTOK_PERSONAL_MAX_LISTENERS` (200), `TIKTOK_PERSONAL_LISTENER_ENABLED` (true). See `.env.example`.

## Not included

Proxy, old message sync, custom flow steps, broadcasts, contact filter field.
