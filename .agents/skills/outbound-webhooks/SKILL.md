---
name: outbound-webhooks
description: >-
  Use when adding or changing an outbound webhook event (`message_received`,
  `message_sent`, `message_read`, `message_failed` or a new one), the `messages`
  webhook condition, `PublicMessageContent`, the `WebhookDelivery` worker,
  signing secrets, delivery history/resend, or the webhook payload docs. Covers
  where events are recorded, what a new event must add, and what it inherits.
---

# Outbound webhooks

Contract and operator behaviour: `docs/outbound-webhooks.md` (read it first). Invariant: AGENTS.md 29.

## Adding an event

1. Add the value to the `messages` condition's `events` enum (`webhookMessageEvents`, `packages/database/src/partials/webhook.ts`) and to `WEBHOOK_DELIVERY_EVENT_TYPE_BY_MESSAGE_EVENT`; the template-literal type fails the build if the two drift.
2. Call a producer helper from `packages/business/src/webhook/message-event-recorder.ts` **right after the producer's write succeeds**; each records the event and enqueues the deliveries (calling `webhookDeliveryService.recordMessageEvent` directly skips the enqueue). Never inside a `Message` transaction: `Message` is sharded and may be another database (D1). The service opens its own short main-database transaction and dedupes by `event_id` (`<event>-<messageId>`) plus `webhookId`.
   - Received side: `recordMessageWebhookEvent` (strict): a recording failure throws so the inbound job retries.
   - Send side: `recordMessageWebhookEventBestEffort` (warns with `{ err }`, never rethrows: the provider already accepted the message), or `recordStoredMessageWebhookEventBestEffort` for a stored message, reached from the worker through `recordOutgoingWebhookEvent`.
   - Direct conversations only (`conversationKindOfSource`); never comments or reviews.
3. The payload is built inside `recordMessageEvent` (`buildMessageEventPayload` and `toPublicMessageContent`); do not build it yourself. A new message shape gets a validated allowlist kind, never a raw copy; anything unknown is `unsupported`. Snapshot the content before any hard delete.
4. If a channel reports the event asynchronously, set `messageReceipts` in `CHANNEL_CAPABILITIES` (`packages/utils/src/channel.ts`); shared code never tests the channel name.
5. Update `docs/outbound-webhooks.md` (events, envelope, samples, JSON schema, channel matrix), then run `cli-mcp-docs`.
6. Tests: exactly one event per message, a retried job adds none, a failed or deleted send gives no `message_sent`, per-kind mapper allowlists.

## What a new event inherits (never re-implement)

- Subscription matching and the per-workspace cache (`message-subscriptions.ts`), including `inboxScope` `all` vs `selected`. Invalidation bumps a per-workspace generation key, and a cache fill is written only if the generation is unchanged, so a stale load cannot overwrite a newer write.
- Delivery: the `WebhookDelivery` hypertable (3-day retention, `(id, createdAt)` keys, purge registration), the worker, retries, `Retry-After`, circuit breaker, pause/disable/resume, pinned SSRF-safe transport.
- Queue: deliveries run on the `webhookDelivery` queue (`packages/worker-config/src/queues/webhook-delivery/`), consumed inside the `low` process; never enqueue them on `low`. Per-webhook in-flight cap (`permits.ts`), an over-cap wake-up is dropped and marks the webhook busy; each finishing delivery wakes the next due row (`busy.ts`), and one deduplicated heartbeat job per webhook and 2s bucket is only the fallback (never re-add a job per row); pause = one `resume` job + probe + drain (`resume.ts`), not a job per row. Half-open lives in the breaker counter (`trip` leaves it at threshold-1), not in the probe.
- Wake-ups: each retry/deferral queues its own delayed job (a pause-deferral does not); a sweeper is only the safety net, bounded to a 2000-row window per run with a Redis cursor (numbers in `docs/outbound-webhooks.md`). Do not add polling for a new event.
- Signing: Standard Webhooks headers and the encrypted secret (`signing-secret.ts`, server-only subpath; keep it out of the builder router graph, invariant 25).
- History, resend and the UI card.

If something here is missing for your event, extend the shared piece; do not fork it.

## Ads attention events (not message events)

`attention_opened` / `attention_resolved` / `attention_summary` come from the `adsAttention` condition (`WEBHOOK_ADS_ATTENTION_CONDITION_TYPE`, validated once in `webhook/ads-attention-condition.ts` for builder and API). They are produced by the attention outbox, not a message producer: `ads-attention/webhook-dispatch.ts` hands each `AdsAttentionEvent` row off in one transaction with `recordWebhookDeliveries(tx)` (no second HTTP stack, no per-recipient ledger), and storm windows/members live in `AdsAttentionWebhookSummary*`. A new attention event type: extend `WEBHOOK_DELIVERY_EVENT_TYPE_BY_ATTENTION_TRANSITION` (own `ALTER TYPE ... ADD VALUE` migration, committed before any writer uses it), the history labels and `docs/outbound-webhooks.md`.
