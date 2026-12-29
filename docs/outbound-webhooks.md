# Outbound message webhooks

Outbound webhooks can send four message events to your own server, so a headless client can run its own UI and reply through `POST /v1/conversations/{id}/messages`:

| Event | When |
|---|---|
| `message_received` | A contact sent a message in a direct conversation |
| `message_sent` | A message to a contact was accepted by the channel |
| `message_read` | The channel reported that the contact read an outgoing message |
| `message_failed` | An outgoing message failed for good |

Scope: **direct conversations only**. Comments (the existing comment events are unchanged), reviews, reactions, the delivered status, edits, deletes, history imports and channel connect/disconnect events are not sent.

- Public API: `webhooks.*` (create/update a webhook with a `messages` condition, read its delivery history, resend, resume, reveal and rotate the signing secret). Every UI action has an operation.
- Code: `packages/business/src/webhook/` (`delivery-service.ts`, `message-event-payload.ts`, `message-subscriptions.ts`, `signing-secret.ts`), `packages/business/src/message/public-content.ts`, `packages/database/src/schema/webhook-delivery.ts`, delivery logic in `apps/worker/src/webhook-delivery/`, consumed from the `webhookDelivery` queue by a second Worker inside the `low` worker process (`apps/worker/src/low/worker.ts`; queue in `packages/worker-config/src/queues/webhook-delivery/`; the legacy executor stays in `apps/worker/src/webhook/`), UI in `apps/builder/src/features/webhooks/`.
- Agent rules for changing it: `.agents/skills/outbound-webhooks/SKILL.md`.

## Subscribing: the `messages` condition

A webhook subscribes through one condition of type `messages`. A webhook holds at most one, and trigger actions reject it.

```json
{
  "type": "messages",
  "value": {
    "events": ["received", "failed"],
    "inboxScope": "all",
    "inboxIds": []
  }
}
```

- `events`: at least one of `received`, `sent`, `read`, `failed`; unique. It applies to every selected event.
- `inboxScope` is explicit; an empty list never means "all".
  - `"all"`: every inbox of the workspace, **including inboxes connected later**. `inboxIds` must be empty. A new inbox needs no webhook change.
  - `"selected"`: only the listed inboxes. Inboxes connected later are **not** included, even if you listed every inbox that existed at the time. `inboxIds` needs at least one id, unique, each from the workspace.
- A `"selected"` scope with no ids, an `"all"` scope with ids, an id from another workspace, an empty `events` list and a second `messages` condition are validation errors.

## Envelope

The body is JSON in snake_case. The same envelope is used for all four events.

| Field | Notes |
|---|---|
| `event` | `message_received`, `message_sent`, `message_read` or `message_failed` |
| `event_id` | `<event>-<messageId>`, for example `message_sent-msg_123`. One id per event and message: the same for every endpoint, retry and resend |
| `occurred_at` | ISO 8601 UTC |
| `workspace_id`, `conversation_id`, `contact_id` | Ids; the payload carries no contact email or phone, call `contacts.get` |
| `channel` | `{ "type": "<channel type>", "inbox_id": "<id>" }` |
| `message` | `{ "id", "content" }`, see [Message content](#message-content) |
| `sender` | `message_sent` only: `{ "type", "id", "name" }` |
| `error` | `message_failed` only: `{ "code", "title" }` |

`sender.type`:

| Type | Meaning | `id` / `name` |
|---|---|---|
| `bot` | Flow, sequence, broadcast, template, AI agent | null |
| `user` | A workspace member sent it from the inbox | member id and name |
| `api` | Sent through the public API or an API token | `id` is null (no token id is stored) |
| `system` | System message (for example a minigame outcome) | null |
| `external` | Echo of a message sent outside ChatbotX (the provider's own app) | null |

`error`: `code` is the provider's code (for example WhatsApp `131047`), or null; `title` is a short text. The raw provider response is never sent.

`message_failed` is sent only for a **terminal** failure of an outgoing message: a final synchronous send failure, or an asynchronous provider failure. Retryable failures are never announced. A failed message is usually deleted from ChatbotX straight afterwards (only a member's inbox message is kept), so `messages.get` returns 404 for it: use the payload, which is a snapshot taken before the delete. On Messenger, Instagram and SMS a network error is treated as final although the provider may have delivered the message ("we could not confirm"), so a `message_failed` can be followed by a `message_sent` with `sender.type` `external` (the provider's echo of the message; the failed row was deleted, so it is not matched to our own send) or by a receipt for the same message.

### Order and duplicates

- One event per stored message. A channel that returns several provider ids for one send still yields one `message_sent`.
- Order between events is **not guaranteed**: a `message_read` can arrive before its `message_sent`. Order by `occurred_at`.
- Delivery is at least once. Dedupe on `event_id` (or the `webhook-id` header, see below).

## Message content

`message.content` is a `PublicMessageContent`: a `kind` plus the fields of that kind, plus `attachments`. It is channel-agnostic and copies an allowlist of fields, so internal ids, flow tokens, button payloads, email HTML, card details and contact email/phone never leave.

| `kind` | Fields |
|---|---|
| `text` | `text`, `truncated` |
| `media` | `text`, `truncated` (text sent with attachments) |
| `location` | `latitude`, `longitude`, `name`, `address` |
| `button_reply` | `title` only. The contact tapped a visible button; the postback / quick-reply payload is never exposed. Taps without a visible label, special actions and list replies arrive as `text` |
| `email` | `subject`, `from`, `to`, `cc`, `text`, `truncated`; never the HTML |
| `contact_card` | `contacts`: `[{ name, phones, emails }]` (a contact the sender shared) |
| `template` | `name`, `language` (WhatsApp and Messenger templates). A flow message with buttons or a carousel is `text` |
| `story_reply` | `story_id` |
| `story_mention`, `reel_share` | no fields |
| `shared_post` | `post_id`, `url` |
| `order` | `note`, `title`, `amount_text`, `items`: `[{ retailer_id, name, quantity, item_price, currency }]` |
| `product` | `items`: `[{ retailer_id, product_id, name, price, currency }]` |
| `form_response` | `name`, `answers`; never the flow token |
| `call` | `direction`, `status`, `duration_seconds`: a finished WhatsApp call (`direction` is `userInitiated` or `businessInitiated`). A voice-channel call is not a `call`: its start is the text message "Incoming call" (`text`), and what the caller says arrives as `text` too |
| `payment_method` | `payment_method` |
| `unsupported` | `channel_content_type`: the channel sent a content type ChatbotX does not map. Fetch the message with `messages.get` if you need more |

`attachments` is `[{ id, type, mime_type, name, size }]` and has no URL, because media links expire. Get the current link from `messages.get` (`attachments[].url`).

`text` is limited to 16 KB (UTF-8 bytes); when it is cut `truncated` is `true`. The whole content (attachments included) is kept under 18 KB of JSON, so the body stays under the roughly 20 KB guide of Standard Webhooks; over that budget the text is shortened or lists lose items and `truncated` is set. Lists are capped (50 items, 20 attachments).

A known attribute kind wins over location, location over media, media over text.

### Content ChatbotX cannot parse yet

A channel whose parser does not understand a message type stores it with an `unsupported_content` marker, and it is delivered as `unsupported` (never as empty text):

- Telegram: location, contact, venue, poll, dice, video note
- Instagram via Facebook: location
- WhatsApp: message types ChatbotX does not know

These become real kinds when the integrations are extended. Receivers must treat an unknown `kind` as `unsupported`.

## Channels

| Channel | `message_received` | `message_sent` | `message_read` | `message_failed` |
|---|---|---|---|---|
| WhatsApp | yes | yes | yes | yes (send failure and provider receipt) |
| API channel | yes | yes, when your callback URL accepts the message | yes (reported by your system through the delivery-status endpoint) | yes (same) |
| SMS | yes | yes | no | yes (send failure and the carrier's failed / undelivered receipt) |
| Messenger, Instagram, Instagram via Facebook, Telegram, Email, LINE, Zalo, Zalo Personal, TikTok, TikTok Personal, Voice | yes | yes | no | final send failures only |
| Webchat | yes | yes | no | final send failures only |
| Threads | no (comments only) | no | no | no |

Every channel still gets `message_failed` for a final synchronous send failure. Some terminal outcomes emit no failure event: a voice caller who hung up, an SMS contact who opted out, and a send that could not be queued.

`message_sent` also covers the external echo (`sender.type` `external`) when ChatbotX can tell, with certainty, that the message was not its own send. If matching the echo to our own sends fails, nothing is recorded: a missing echo is better than a duplicate. Voice and API-channel sends that return no provider id are still announced once the channel accepted them. An API channel with no callback URL delivers nothing, so it announces no `message_sent`.

For the API channel, your system reports `read` and `failed` through the delivery-status endpoint (`POST /v1/channels/api/delivery-status`) with `messageId` (the id your callback returned for the message) and `contact.sourceId` (the contact's id in your system). Both fields are required (a request without `contact.sourceId` is rejected with a validation error). `timestamp` is required, an ISO 8601 datetime with a UTC offset (for example `2026-01-01T00:00:00Z`); anything else is rejected with a validation error. A status for a message whose callback returned no id cannot be matched: no `message_read` or `message_failed` webhook is recorded for it, though a `read` still marks that contact's conversation as read in the inbox. If `contact.sourceId` matches no contact on that API inbox, the request is still accepted (`204`) but the status is not applied and no webhook is recorded. `occurred_at` of `message_read` and `message_failed` is the `timestamp` you report (a time in the future is recorded as the time we process the report).

## Delivery

- At least once, never exactly once. A receiver must dedupe.
- Each delivery is a `POST` with `Content-Type: application/json`, `User-Agent: Webhook/1.0` and the three signature headers below.
- Timeouts: 1 second to connect, 5 seconds in total. Respond fast and process asynchronously.
- Attempts: 3 in total, now, +60 seconds, +600 seconds (`WEBHOOK_DELIVERY_RETRY_DELAYS`; timeouts are `WEBHOOK_DELIVERY_CONNECT_TIMEOUT_MS` and `WEBHOOK_DELIVERY_TIMEOUT_MS`).
- Any `2xx` is success. These are retried: network error, timeout, transient DNS failure, `408`, `429`, `5xx`. The next attempt waits for the larger of the `Retry-After` header and the scheduled delay, capped at 1 hour. These fail at once: any `3xx` (redirects are never followed), other `4xx`, a URL that resolves to a private or internal address.
- `410 Gone` fails the delivery **and disables the webhook** (`disabledAt`, with a reason).
- Circuit breaker: after a run of consecutive failures (`WEBHOOK_DELIVERY_BREAKER_THRESHOLD`, 20 by default) the webhook is paused for `WEBHOOK_DELIVERY_BREAKER_PAUSE_SECONDS` (10 minutes by default). Paused deliveries wait; they are not failed and spend no attempt, and a paused row has no wake-up job of its own (see Pause and resume below). Only a `410 Gone` disables a webhook (there is no automatic disable after repeated failures); a disabled webhook stays off until you resume it. A turned-off webhook (`active` false) and a disabled webhook are not subscribers: events that happen while it is turned off or disabled create no delivery at all, so they cannot be resent. Only deliveries already queued when it was turned off or disabled end as `skipped`. Changes to a webhook's subscription (create, update, turn on or off, resume) take effect in every process immediately. Resume wakes deliveries that were waiting out a retry delay or a pause. **Resume** clears both the pause and the disable (`webhooks.resume`, or the button on the webhook).
- A delivery still unfinished after 6 hours is marked failed (expired).
- Queue and fairness: deliveries run on their own `webhookDelivery` queue (consumed inside the `low` worker process at `WEBHOOK_DELIVERY_CONCURRENCY`, 20 by default), so a broadcast never delays receipts on `low`. One webhook has at most `WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK` (4) deliveries in flight across all worker processes: a Redis sorted set of permits that expire with the delivery lease, taken before the row is claimed and returned when the attempt ends. A job over the cap is dropped without touching the row (see In-flight cap below); if Redis is down the cap is skipped (a warning), never a drop.
- Pause and resume: when the breaker pauses a webhook it schedules one `resume` job for `pausedUntil`. A row that reaches the worker while its webhook is paused is deferred to `pausedUntil` with no wake-up job. When the pause ends, the resume job wakes 3 waiting rows as a probe. The breaker is half-open from the moment it pauses the webhook: the failure counter is left one short of the threshold (for the pause plus an hour), so the first failure after the pause pauses it again whoever woke the row (probe, sweeper, retry timer) and a dead endpoint costs one failure, not the backlog. A success resets the counter. If the probe finds nothing due because the worker's clock is ahead of the database's, the resume job runs once more 6 seconds later. The first probe success starts a drain: 100 waiting rows every 2 seconds, oldest due first (the cursor is `(nextAttemptAt, id)`), until the backlog is gone; it stops if the webhook is paused, turned off or deleted. Resume by hand skips the probe and wakes the waiting rows in the bounded batches below.
- Wake-ups: every retry and deferral queues its own delayed job, so waiting rows do not depend on polling. A sweeper (every 15 seconds) is only the safety net: it wakes up to 200 due rows per run, never rows of a webhook that is paused right now and, within 10 seconds, repeats 1000-row batches to expire stale ones. Resume makes waiting rows due in bounded batches for up to 5 seconds; rows it does not reach keep their delayed wake-ups. A wake-up that fires up to 5 seconds before the database clock says the row is due is queued once more. A sweep looks at no more than 2000 due rows (ordered by due time, then id) from a cursor kept in Redis, with a 5 second statement timeout, and skips rows of paused webhooks among them; the cursor wraps to the start at the end of the due rows, so rows of a large paused backlog cost bounded work per run and every eligible row is reached within a few runs. Without Redis every sweep starts from the beginning.
- In-flight cap: a wake-up that finds its webhook at the cap (4) is dropped, leaving its row pending and due. The webhook is marked busy in Redis (30 second TTL) and every delivery that finishes with a permit wakes the next due row of a busy webhook (oldest due first, by `nextAttemptAt` then id, read through the per-webhook partial index `(webhookId, nextAttemptAt, id)`; a busy webhook that is paused, off or deleted wakes nothing and stops being busy after one state read; a row is claimed with a short Redis lock so concurrent finishers wake different rows; a webhook that is not busy costs one Redis read and no database query). The marker is cleared when no due row is left. A deduplicated heartbeat job per 2 second interval (it re-arms under a later interval than its own, even if it ran early) wakes up to 4 due rows and re-arms while rows remain (it stops when the webhook is paused, off or deleted), so a stalled chain resumes. Work is linear in the backlog; the sweeper is the safety net.
- History: every delivery is kept for **3 days** (the window is approximate: storage drops whole day chunks). `webhooks.listDeliveries` shows status, attempts, last response status and last error, without the payload; `webhooks.getDelivery` returns one delivery with the exact payload sent. `deliveryId` is opaque (`<id>.<createdAtMs>`): take it from the list. Resend a delivery with `webhooks.resendDelivery`; it creates a new delivery with the same payload and the webhook's current URL and secret. Only a finished delivery (succeeded, failed or skipped) can be resent, and only while no other copy of that event is still pending or processing for the webhook. A deleted, turned-off or disabled webhook cannot resend; the errors are `404`, and `409` with code `webhookDeliveryInProgress`, `webhookUnavailable` or `webhookDeliveryAlreadyQueued`. In the builder, the history list needs the `webhooks` permission, but reading one delivery (its payload is message content) and resending need workspace admin rights (`superAdmin`), as the public API needs a full-access token.
- Blocked workspaces are skipped, not retried.

### Operations

| Operation | Route | CLI |
|---|---|---|
| `webhooks.create` / `webhooks.update` | `POST /v1/webhooks`, `PUT /v1/webhooks/{id}` (accept the `messages` and `adsAttention` conditions) | `webhooks create` / `update` |
| `webhooks.listAttentionSummaryEvents` | `GET /v1/webhooks/{id}/attention-summaries/{summaryId}/events` (`cursor`, `limit` 1 to 100, default 50) | `webhooks attention-summary events` |
| `webhooks.listDeliveries` | `GET /v1/webhooks/{id}/deliveries` (`status`, `event`, `cursor`, `limit` 1 to 100, default 50) | `webhooks deliveries list` |
| `webhooks.getDelivery` | `GET /v1/webhooks/{id}/deliveries/{deliveryId}` (full-access token: the body holds message content) | `webhooks deliveries get` |
| `webhooks.resendDelivery` | `POST /v1/webhooks/{id}/deliveries/{deliveryId}/resend` (full-access token) | `webhooks deliveries resend` |
| `webhooks.resume` | `POST /v1/webhooks/{id}/resume` | `webhooks resume` |
| signing secret, reveal | `GET /v1/webhooks/{id}/signing-secret` (full-access token, `Cache-Control: no-store`) | `webhooks signing-secret get` |
| signing secret, rotate | `POST /v1/webhooks/{id}/signing-secret/rotate` (same; `409 webhookSigningSecretConflict` on a concurrent rotation, `409 webhookSigningSecretGraceActive` while the previous secret is still valid) | `webhooks signing-secret rotate` |


### Identifiers

- `event_id` (body) identifies the event.
- `webhook-id` (header) is stable per event and webhook: `<event_id>-<webhook id>`, for example `message_sent-123-456`. It is the same on every automatic retry and every manual resend. A receiver that already processed it ignores the repeat. Resend is meant for deliveries your server did not process.

## Verifying the signature

Every outbound webhook is signed following [Standard Webhooks](https://www.standardwebhooks.com/) ([spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)), including webhooks created before signing existed.

| Header | Value |
|---|---|
| `webhook-id` | Stable per event and webhook (`<event_id>-<webhook id>`); the same on every retry and resend |
| `webhook-timestamp` | Unix time in seconds when the attempt was signed (changes on every attempt) |
| `webhook-signature` | Space-separated list of `v1,<base64>` entries |

Each entry is `base64(HMAC-SHA256(key, "{webhook-id}.{webhook-timestamp}.{body}"))` where `body` is the exact raw bytes received. **Verify the raw body, before any JSON parse and re-serialisation.**

The secret looks like `whsec_<base64>`. The HMAC key is the **base64-decoded** part after `whsec_` (32 bytes), not the whole string.

- Reveal it with `webhooks.getSigningSecret` (workspace admin only; the value is never returned by other reads, logs or lists). Rotate it with `webhooks.rotateSigningSecret`.
- During the 24 hours after a rotation both the new and the previous secret sign, so the header carries two `v1` entries. Accept the request if **any** entry matches **any** secret you hold. After the grace period only the new secret signs. A second rotation inside that window is refused with `409 webhookSigningSecretGraceActive` (the message says until when), so the first key never dies early; the check is part of the same atomic compare-and-set as the write.
- Compare in constant time.
- Reject a `webhook-timestamp` outside a tolerance (5 minutes is common), to stop replays. The retry schedule re-signs every attempt with a new timestamp, so a legitimate retry is never older than the tolerance.


### Node.js

```js
import { createHmac, timingSafeEqual } from "node:crypto"

const TOLERANCE_SECONDS = 5 * 60

// `rawBody` is the request body as a string/Buffer exactly as received.
export function verifyWebhook(headers, rawBody, secrets) {
  const id = headers["webhook-id"]
  const timestamp = headers["webhook-timestamp"]
  const signatureHeader = headers["webhook-signature"]
  if (!(id && timestamp && signatureHeader)) {
    return false
  }
  const age = Math.abs(Date.now() / 1000 - Number(timestamp))
  if (!Number.isFinite(age) || age > TOLERANCE_SECONDS) {
    return false
  }
  const signedContent = `${id}.${timestamp}.${rawBody}`
  for (const secret of secrets) {
    const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64")
    const expected = createHmac("sha256", key).update(signedContent).digest()
    for (const entry of signatureHeader.split(" ")) {
      const [version, signature] = entry.split(",")
      if (version !== "v1" || !signature) {
        continue
      }
      const received = Buffer.from(signature, "base64")
      if (received.length === expected.length && timingSafeEqual(received, expected)) {
        return true
      }
    }
  }
  return false
}
```

### PHP

```php
<?php
const TOLERANCE_SECONDS = 300;

// $rawBody: file_get_contents('php://input'), exactly as received.
// $headers: lowercase keys, e.g. array_change_key_case(getallheaders(), CASE_LOWER).
function verifyWebhook(array $headers, string $rawBody, array $secrets): bool
{
    $id = $headers['webhook-id'] ?? null;
    $timestamp = $headers['webhook-timestamp'] ?? null;
    $signatureHeader = $headers['webhook-signature'] ?? null;
    if (!$id || !$timestamp || !$signatureHeader || !ctype_digit((string) $timestamp)) {
        return false;
    }
    if (abs(time() - (int) $timestamp) > TOLERANCE_SECONDS) {
        return false;
    }
    $signedContent = $id . '.' . $timestamp . '.' . $rawBody;
    foreach ($secrets as $secret) {
        $key = base64_decode(preg_replace('/^whsec_/', '', $secret));
        $expected = base64_encode(hash_hmac('sha256', $signedContent, $key, true));
        foreach (explode(' ', $signatureHeader) as $entry) {
            $parts = explode(',', $entry, 2);
            if (count($parts) === 2 && $parts[0] === 'v1' && hash_equals($expected, $parts[1])) {
                return true;
            }
        }
    }
    return false;
}
```

### Python

```python
import base64
import hashlib
import hmac
import time

TOLERANCE_SECONDS = 300


def verify_webhook(headers: dict, raw_body: bytes, secrets: list[str]) -> bool:
    """`headers` keys lowercase; `raw_body` exactly as received."""
    msg_id = headers.get("webhook-id")
    timestamp = headers.get("webhook-timestamp")
    signature_header = headers.get("webhook-signature")
    if not (msg_id and timestamp and signature_header):
        return False
    try:
        if abs(time.time() - int(timestamp)) > TOLERANCE_SECONDS:
            return False
    except ValueError:
        return False
    signed_content = f"{msg_id}.{timestamp}.".encode() + raw_body
    for secret in secrets:
        key = base64.b64decode(secret.removeprefix("whsec_"))
        expected = base64.b64encode(
            hmac.new(key, signed_content, hashlib.sha256).digest()
        ).decode()
        for entry in signature_header.split(" "):
            version, _, signature = entry.partition(",")
            if version == "v1" and hmac.compare_digest(expected, signature):
                return True
    return False
```

## JSON schema

The event body (`messageEventPayloadSchema` in `packages/business/src/webhook/message-event-payload.ts`). `message.content` is the union of the kinds above, each with `attachments`.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "required": ["event", "event_id", "occurred_at", "workspace_id", "conversation_id", "contact_id", "channel", "message"],
  "properties": {
    "event": { "enum": ["message_received", "message_sent", "message_read", "message_failed"] },
    "event_id": { "type": "string" },
    "occurred_at": { "type": "string", "format": "date-time" },
    "workspace_id": { "type": "string" },
    "conversation_id": { "type": "string" },
    "contact_id": { "type": "string" },
    "channel": {
      "type": "object",
      "required": ["type", "inbox_id"],
      "properties": { "type": { "type": "string" }, "inbox_id": { "type": "string" } }
    },
    "message": {
      "type": "object",
      "required": ["id", "content"],
      "properties": {
        "id": { "type": "string" },
        "content": {
          "type": "object",
          "required": ["kind", "attachments"],
          "properties": {
            "kind": {
              "enum": ["text", "media", "location", "button_reply", "email", "contact_card", "template", "story_reply", "story_mention", "reel_share", "shared_post", "order", "product", "form_response", "call", "payment_method", "unsupported"]
            },
            "attachments": {
              "type": "array",
              "items": {
                "type": "object",
                "required": ["id", "type", "mime_type", "name", "size"],
                "properties": {
                  "id": { "type": "string" },
                  "type": { "type": "string" },
                  "mime_type": { "type": "string" },
                  "name": { "type": ["string", "null"] },
                  "size": { "type": "number" }
                }
              }
            }
          }
        }
      }
    },
    "sender": {
      "type": "object",
      "required": ["type", "id", "name"],
      "properties": {
        "type": { "enum": ["bot", "user", "api", "system", "external"] },
        "id": { "type": ["string", "null"] },
        "name": { "type": ["string", "null"] }
      }
    },
    "error": {
      "type": "object",
      "required": ["code", "title"],
      "properties": { "code": { "type": ["string", "null"] }, "title": { "type": "string" } }
    }
  }
}
```

## Sample payloads

`message_received`, a text message:

```json
{
  "event": "message_received",
  "event_id": "message_received-msg_01",
  "occurred_at": "2026-12-23T08:15:02.481Z",
  "workspace_id": "ws_01",
  "conversation_id": "conv_01",
  "contact_id": "ctc_01",
  "channel": { "type": "telegram", "inbox_id": "inb_01" },
  "message": {
    "id": "msg_01",
    "content": { "kind": "text", "text": "Hi, is the blue one in stock?", "truncated": false, "attachments": [] }
  }
}
```

`message_received`, a location the channel could not parse (Telegram):

```json
{
  "event": "message_received",
  "event_id": "message_received-msg_02",
  "occurred_at": "2026-12-23T08:16:40.012Z",
  "workspace_id": "ws_01",
  "conversation_id": "conv_01",
  "contact_id": "ctc_01",
  "channel": { "type": "telegram", "inbox_id": "inb_01" },
  "message": {
    "id": "msg_02",
    "content": { "kind": "unsupported", "channel_content_type": "location", "attachments": [] }
  }
}
```

`message_sent`, from a member with an image:

```json
{
  "event": "message_sent",
  "event_id": "message_sent-msg_03",
  "occurred_at": "2026-12-23T08:17:11.903Z",
  "workspace_id": "ws_01",
  "conversation_id": "conv_01",
  "contact_id": "ctc_01",
  "channel": { "type": "messenger", "inbox_id": "inb_02" },
  "message": {
    "id": "msg_03",
    "content": {
      "kind": "media",
      "text": "Here is the photo",
      "truncated": false,
      "attachments": [{ "id": "att_01", "type": "image", "mime_type": "image/jpeg", "name": "photo.jpg", "size": 48213 }]
    }
  },
  "sender": { "type": "user", "id": "usr_01", "name": "Linh" }
}
```

`message_read`, WhatsApp:

```json
{
  "event": "message_read",
  "event_id": "message_read-msg_04",
  "occurred_at": "2026-12-23T08:18:30.250Z",
  "workspace_id": "ws_01",
  "conversation_id": "conv_02",
  "contact_id": "ctc_02",
  "channel": { "type": "whatsapp", "inbox_id": "inb_03" },
  "message": {
    "id": "msg_04",
    "content": { "kind": "template", "name": "order_update", "language": "en", "attachments": [] }
  }
}
```

`message_failed`, WhatsApp provider failure:

```json
{
  "event": "message_failed",
  "event_id": "message_failed-msg_05",
  "occurred_at": "2026-12-23T08:19:02.730Z",
  "workspace_id": "ws_01",
  "conversation_id": "conv_02",
  "contact_id": "ctc_02",
  "channel": { "type": "whatsapp", "inbox_id": "inb_03" },
  "message": {
    "id": "msg_05",
    "content": { "kind": "text", "text": "Your order has shipped", "truncated": false, "attachments": [] }
  },
  "error": { "code": "131047", "title": "Re-engagement message: more than 24 hours since the contact last replied" }
}
```

## Changes for existing webhooks

Webhooks created before message events keep their behaviour, with these changes:

- The `User-Agent` is now the neutral `Webhook/1.0`.
- Every request carries the Standard Webhooks signature headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`); the signing secret is created on first use.
- Redirects are no longer followed (they never were safe: the target was not checked). A 3xx answer is logged with its `Location` and ends the delivery.
- Requests go to the address that was validated, so a DNS answer that changes between check and connect cannot reach a private host.
- A webhook that is disabled (`disabledAt` set) is no longer delivered to.

## Ads attention events (the `adsAttention` condition)

A webhook can also receive the ads that need attention (`ads.listAttention`) as they open and resolve. It subscribes through one condition of type `adsAttention` (at most one per webhook; not a trigger event). Created and changed through `webhooks.create` / `webhooks.update`; the builder shows it read only and keeps it unchanged when the page is saved.

```json
{
  "type": "adsAttention",
  "value": {
    "events": ["opened", "resolved"],
    "networkScope": "all", "networks": [],
    "accountScope": "selected", "accounts": [{ "network": "meta", "adAccountId": "act_123" }],
    "kindScope": "selected", "kinds": ["rejected", "billingWarning"]
  }
}
```

- Each scope is explicit: `all` covers every value, including networks, ad accounts and kinds added later (its list must be empty); `selected` covers only the listed ones (at least one, unique). Filters intersect: a selected account must be inside the selected networks. At most 500 accounts, each known to the workspace (its inventory or attention state).
- Recipients are fixed when the transition is written: the webhooks whose active condition selects it at that moment. Editing, removing or adding a condition later never changes who receives an already written transition (a new condition receives no older one); a webhook deleted, turned off or disabled before the hand-off is skipped.

| Event | When |
|---|---|
| `attention_opened` | An item opened (or reopened: a new `episode_id`) |
| `attention_resolved` | An item resolved (same `episode_id` as its opening) |
| `attention_summary` | A storm window of one ad account ended with transitions that were not sent alone |

```json
{
  "schema_version": 1,
  "event": "attention_opened",
  "event_id": "attention_opened-701",
  "occurred_at": "2026-12-26T08:15:00.000Z",
  "workspace_id": "101",
  "network": "meta",
  "ad_account_id": "act_123",
  "attention": {
    "id": "501", "episode_id": "601", "subject_key": "ad:1234",
    "kind": "rejected", "reason_code": "1815694", "item_revision": "42"
  }
}
```

- Allowlist: ids, kinds, codes and times only; never names, provider messages, tokens or funding details. The body is built from the stored transition, so a retry or resend sends the same bytes.
- Ordering: HTTP arrival order is not guaranteed. Of two events about one item, the higher `item_revision` is newer; a resolution carries its opening's `episode_id`. A resolution is handed off only after its opening.
- Storms: per webhook and ad account, at most **20 openings are sent alone per 5-minute window** (fixed windows aligned on the database clock, so up to 40 can arrive around a window boundary). Further openings, and `rejected`/`deliveryIssue` openings of campaigns, ad sets and ads while the account has an open `accountUnavailable` or `reconnect` item, become members of one `attention_summary` sent when the window ends; the resolution of a summarized opening joins a summary too. Nothing is dropped: list a summary's transitions (each with the envelope it would have had alone, `reason` `parent`/`limit`/`opening` and the hiding `parentEpisodeId`) with `webhooks.listAttentionSummaryEvents` (`GET /v1/webhooks/{id}/attention-summaries/{summaryId}/events`, CLI `webhooks attention-summary events`), kept 30 days after the summary was sealed.

```json
{
  "schema_version": 1, "event": "attention_summary", "event_id": "attention_summary-801",
  "occurred_at": "2026-12-26T08:20:00.000Z", "workspace_id": "101", "network": "meta", "ad_account_id": "act_123",
  "summary": {
    "id": "801", "window_start": "2026-12-26T08:15:00.000Z", "window_end": "2026-12-26T08:20:00.000Z",
    "member_count": 84,
    "counts": [{ "kind": "deliveryIssue", "transition": "opened", "reason": "parent", "count": 84 }],
    "sample_event_ids": ["attention_opened-702"], "truncated": true
  }
}
```

- Delivery, signing, retries, history (3 days) and resend are the ones above. The hand-off runs every 15 seconds (`adsAttentionWebhookDispatch`), so an event leaves within about 15 seconds of the transition, a summary within about 15 seconds of its window's end.
- Exactly one delivery row per transition and webhook (each transition is handed off once, in one transaction with its deliveries); HTTP delivery stays at least once.
- Operations: `docs/ads-operations.md` ("Needs attention webhooks").

## Known limitations

- Head-of-line blocking is limited, not gone: deliveries have their own queue and concurrency (`WEBHOOK_DELIVERY_CONCURRENCY`), so they cannot delay `low` receipts, but all webhooks share those slots. The per-webhook cap (4) stops one webhook from taking every slot; endpoints that answer slowly (up to the 5s timeout) still hold their share. A backlog above the cap is woken as deliveries finish, so a webhook's throughput is cap / endpoint latency; the heartbeat only recovers a stalled chain. While busy, each finished delivery costs one database read of up to 8 rows. Without Redis the cap and the probe drain are off (the sweeper still wakes rows, 200 per run).
- Rollout: a delivery job queued on `low` by an older build is no longer handled. The row stays due and the sweeper wakes it on the new queue.
- After a pause ends, the sweeper may also wake up to 200 due rows of that webhook before the probe's result is known; the half-open breaker pauses the webhook again on the first failure. Failures of requests already in flight when the breaker trips also re-pause it, extending the pause by at most one request.

- Recording is not in the same transaction as the message: messages live in a sharded store that can be another database. If the process crashes between the channel accepting a send (or the message being saved) and the event being recorded, that one event can be lost. Events are never duplicated: recording is idempotent by `event_id`. Inbound jobs that fail while recording are retried.
- Messenger Marketing Messages campaign sends do not produce `message_sent`: their echo is deliberately not announced.
- A missing external echo is possible when matching the echo to our own sends fails.
- A template re-send caused by an unrelated bookkeeping failure after the provider accepted the first send produces a second real send and a second `message_sent`.
- A `message_failed` for a network error on Messenger, Instagram or SMS means "not confirmed", not "not delivered".
- Parser gaps are delivered as `unsupported` until those integrations are extended.
- History is kept 3 days; the window is approximate because storage drops whole chunks. A delivery older than that cannot be listed or resent.
- If the scheduler is down for more than about a day, live rows that cross into a compressed chunk are not expired and stay pending in history until retention drops them.
- Not covered: the delivered status, comments in this format, reactions and reviews.
- Ads attention: a resolution more than 30 days after its summarized opening is sent alone (the summary membership it would follow has been deleted).
