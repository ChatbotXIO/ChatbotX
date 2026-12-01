# Ads conversion tracking

ChatbotX attributes chatbot conversations back to the Meta ad that started them —
**CTWA** (Click to WhatsApp), **CTM** (Click to Messenger), and **CTID** (Click to
Instagram Direct) — and reports Leads/Purchases/Revenue on the Ads dashboard, with
delivery back to Meta via the Conversions API (CAPI) so ad platforms can optimize
against real chatbot outcomes.

## The model

| Concept | Where | Notes |
|---------|-------|-------|
| Attribution | `ContactInbox.referral` (`jsonb`, `packages/database/src/schema/contact-inbox.ts`) | Captured off the inbound webhook. WhatsApp carries `ctwaClid`; Messenger/Instagram carry `adId` + `source: "ADS"` (a `SHORTLINK` `source` means an organic ig.me link, never ad-attributed). Two partial indexes back the attribution lookups: `ContactInbox_referral_ctwaClid_idx` and `ContactInbox_referral_adId_idx` (the latter scoped to `source = 'ADS'`). |
| Rule | `AdsConversionRule` (`packages/database/src/schema/ads-conversion-rule.ts`) | Workspace-configured "when X happens on this integration, record a lead/purchase" — trigger kinds `templateSent`/`tagApplied`/`keywordMatched`/`contactReplied`. Configured on a deliberately hidden page (`/dashboard/ads/conversion-events`, not linked from navigation). |
| Event | `AdsConversionEvent` (`packages/database/src/schema/ads-conversion-event.ts`) | One row per recorded conversion. `source` is `automatic` (Meta's own webhook-reported event, WhatsApp only), `rule` (an `AdsConversionRule` fired), or `trigger` (a Trigger automation action fired — see below). `eventType` is `lead` or `purchase`; `capiStatus` tracks CAPI delivery (`pending`/`sent`/`failed`/`skipped_no_scope`/`skipped_region`). |

## Ad touch history

`ContactInbox.referral` is a mutable snapshot of the **last** ad a contact came from;
a newer ad replaces it. Every ad click is also appended to `ContactReferralEvent`
(`packages/database/src/schema/contact-referral-event.ts`), one immutable row per
touch, so a contact who clicked ad 1 and, days later, ad 2 keeps both.

| Concept | Where | Notes |
|---------|-------|-------|
| Writer | `contactReferralEventService.recordAdTouches` (`packages/business/src/contact-referral-event/`) | Called from `contactInboxService.updateTracking` whenever a referral is persisted. Every channel that persists a referral (WhatsApp, Messenger, Instagram, Zalo's Google click) is covered by that one hook. The log is secondary: inside a caller's transaction (the inbound message path) the write runs in a savepoint and a failure is logged without failing the message, because a retry would find the message stored and skip its automation. The Zalo profile lookup uses `contactInboxService.updateTrackingAtomic`: its snapshot and the touch commit together, so a failed touch leaves the snapshot unchanged and a later lookup retries (a click already in the snapshot is not offered again). |
| Dedup | `dedupKey`, unique per `(workspaceId, contactInboxId, dedupKey)` | A click id when the touch has one (`ctwa:`, `gclid:`, `gbraid:`), otherwise `ad:<adId>:<message id or provider timestamp>`, so a webhook retry is a no-op but a second click of the same ad is a new touch. A Zalo profile lookup returns the same gclid on every read, so its click id alone is the key. |
| What counts | `toAdTouches` (`ad-touch.ts`) | The same paid-ad test as attribution (`resolveAdReferral`: `ctwaClid`, or `adId` with `source: "ADS"`) plus a Google click. An organic referral (ig.me shortlink, ref link) is skipped. A touch can have no `adId` (a Zalo Google click); it is kept, never given an invented id. |
| Time | `occurredAt` | The carrying message's time (or the webhook's own timestamp for a referral-only delivery). For a Google click that is when the message arrived, not when the user clicked. |
| Conversion link | `AdsConversionEvent.referralEventId`, `GoogleAdsConversionEvent.referralEventId` | Names the touch a conversion is credited to: the touch of the click it carries, or, for a Messenger/Instagram ad with no click id, the latest touch of that same ad. Attribution itself is unchanged; the `adId`/`ctwaClid`/click-id snapshots stay authoritative, and a contact whose ad predates the log has a null link. |
| Reads | `contacts.listAdReferrals`, `ads.referralStats`, `ads.listReferralAds`, the `{{ad_ids}}` / `{{ad_id}}` system fields, the "Clicked ad" filter | See below. |

There is no backfill: history starts when the writer ships.

- **Contact profile**: `contacts.listAdReferrals` (`GET /v1/contacts/{identifier}/ad-referrals`,
  scope `contacts`) lists a contact's touches newest first, cursor-paginated, and never
  returns click ids. The inbox contact panel shows it as the "Ads history" section.
- **Per-ad report**: `ads.referralStats` (`GET /v1/ads/referral-stats`, scope `ads`),
  also shown under the Ads dashboard. Per ad over a date range: contacts reached
  (`anyTouchContacts`), contacts whose first ad **in the range** it was
  (`firstTouchContacts`), and the lead/purchase conversions credited to its clicks
  (Meta conversions linked to a touch; Google conversions are not counted, though they are linked too). It scans
  every touch in the range, so the range is capped like every Ads report (366 days)
  and the query runs under a 15 s statement timeout, answering 503 `reportTimeout`.
- **System fields**: `{{ad_ids}}` is the contact's distinct ad ids, oldest first (at most
  50), across all its inboxes; `{{ad_id}}` is the first one. Both are null for a contact
  that never came from an ad, and unlike `{{last_ad}}` they do not read the current inbox's
  referral. A workspace custom field with the same name is shadowed by the system field; it stays reachable as `{{raw:ad_id}}` / `{{raw:ad_ids}}`.
- **Contact export**: the optional `sys:adIds` column (header "Ad IDs", off by default
  in the dialog) writes the same list as `{{ad_ids}}`, joined with `, `. The worker
  loads it only when the column is selected, with one query per export page
  (`loopableItemsCount` contacts), not one per contact.
- **Filter**: "Clicked ad" (`clickedAd`) reuses the contact activity store; see
  `docs/contact-activity.md#clicked-ad`. Ad ids to pick come from `ads.listReferralAds`, which
  looks only at the workspace's newest 2000 touches.
- **Purge**: `ContactReferralEvent` cascades from `ContactInbox` and `Workspace` and is
  drained in bounded batches before the final cascade (it sits after the conversion
  tables it is the parent of).

## AI Agent ad context

A customer who just clicked a paid ad often opens with a vague message ("tell me
more", "how much?"). The AI Agent chat reply therefore receives the ad as extra
system-prompt context and **prioritises it** for vague messages. Always on, no
setting.

| Concept | Where | Notes |
|---------|-------|-------|
| Block | `buildAdContextPrompt` (`packages/business/src/ads-conversion/ad-context-prompt.ts`) | Pure. Renders one ad's headline (`adTitle`), text (`adBody`), platform and link (`sourceUrl`) as JSON-quoted values, plus a short rule: treat the ad as the customer's current interest, answer about it when the message is vague even if earlier messages discussed another product, but follow the customer if they clearly name a different product. Never contains `adId` or `ctwaClid`. |
| Gate | `resolveAdContextPrompt` (`apps/worker/src/integration/handlers/automated-response/ad-context.ts`) | Cheapest check first: (1) `isAdContextCandidate` on the `ContactInbox.referral` snapshot, in memory: `resolveAdReferral` is non-null (the same paid-ad test as attribution; an ig.me `SHORTLINK`, a ref link or a Google click is not an ad) and the snapshot carries a headline, text or link (an ad id alone is useless to a model, so a Messenger/Instagram referral with only an `adId` costs no query), (2) the latest Meta ad touch (`contactReferralEventService.findLatestMetaAdTouch`, which, unlike `findLatestAdTouchAt`, does not require an `adId`, so a Click-to-WhatsApp click with a click id but no `source_id` still counts) is fresh: at most `AD_CONTEXT_WINDOW_MS` = 72 hours old and at most `AD_CONTEXT_CLOCK_SKEW_MS` = 5 minutes in the future (the time is Meta's timestamp, not our clock); a never-logged touch counts as stale, (3) that touch carries a headline, text or link. An organic customer costs no query. |
| Copy source | `adCreativeFromTouch` | The block is rendered from the **newest logged touch** (`ContactReferralEvent.sourceUrl` + `metadata`), never from the snapshot. The snapshot is a jsonb merge that can keep an older ad's copy (a CTWA click without `source_id` does not clear `adTitle`/`adBody`; `sourceUrl`/`sourcePlatform` are never cleared) and is last-processed-wins, so out-of-order webhooks can leave it behind or ahead of the log. Only the touch row pairs the copy with its own time. |
| Placement | `runAIReply` (`apps/worker/src/integration/handlers/automated-response/replies.ts`) | After the workspace prompt (and the `Conversation Context` summary), before every guard, so the guards keep the last word. Rebuilt on every reply; never written to the AI history. |
| Failure | `resolveAdContextPrompt` | Any error returns no block and logs a `warn` with `reason: "ad_context_unavailable"`; the reply is never blocked. |

- **Scope**: only the AI Agent chat reply (`replyByAI`, reached by the Default Agent
  and the Global Router through `runAgentReply`). The AI Generate Text flow step,
  comment automation and story reply do not get it.
- **Sanitising**: ad copy comes from the advertiser and Meta, but is still outside
  input headed for a prompt. Each field is flattened to one line, stripped of control
  characters and capped (headline 200, text 600, link 300 characters).
- **Known limits**: Messenger and Instagram referrals often carry only an `adId`
  (the title is optional), so they get no block until an ad name is available. The
  priority is not tied to the message order: within the 72 hours a vague message is
  answered about the ad even if the conversation has since moved to another product.
  The Messenger/Instagram `messaging_referrals` event can arrive separately from the
  message, so the first reply may miss the block if the job runs first.
  The in-memory gate reads the snapshot, so in the rare out-of-order case where
  the snapshot holds a copy-less ad (only an `adId`) while the log's newest touch
  has copy, no block is shown; this keeps adId-only referrals free of a query on
  every reply.

## How conversions get produced

Two independent producers write the same `AdsConversionEvent` table:

1. **Meta Automatic Events** (`source: "automatic"`, WhatsApp only) — Meta detects
   leads/purchases in the conversation itself and reports them via webhook;
   `adsConversionService.ingestAutomaticEvent`
   (`apps/worker/src/integration/handlers/ads-automatic-event.ts`) stores them
   with Meta's own event id as `sourceEventId` and, crucially, with a real order
   value. No workspace configuration beyond enabling Automatic Events on the
   WABA's Ads Optimization (CAPI) tab. Messenger/Instagram have no Meta-side
   equivalent.
2. **The rule engine**, evaluated from the hidden config page's `AdsConversionRule`
   rows — matches on template sends, tag applications, keyword matches, or contact
   replies (`adsConversionService.evaluateConversionTriggerRule` /
   `evaluateAdReferralTriggerRule`, `packages/business/src/ads-conversion/service.ts`).

There is no customer-facing Trigger or Flow-step action that records an
`AdsConversionEvent` today — the rule engine (the hidden config page) is the
only way to configure `source: "rule"` events. (A pair of Trigger automation
actions, `trackAdsLead`/`trackAdsPurchase`, previously bridged this gap by
calling into the same plumbing from `apps/worker/src/trigger/services/action-executor.ts`;
they were removed as unused. `sendMetaCapiEvent` — see below — remains
available and is unaffected.)

The rule engine:

- **Attribution gate**: no `ctwaClid` (WhatsApp) or ad-referral (`adId` +
  `source: "ADS"`, Messenger/Instagram) on the contact inbox → silent no-op. This is
  the single mechanism that keeps organic conversations out of the funnel.
- **Dedup**: `insertIgnoreDuplicate` on a deterministic `sourceEventId`, one
  conversion per event type per contact-inbox per **UTC day**.
- **Delivery**: every insert enqueues the existing `sendConversionEvent` worker job
  (`apps/worker/src/integration/handlers/ads-conversion/send-conversion-event.ts`),
  keyed by the deterministic `ads-conversion-send-{eventId}` job id so retries are
  idempotent. If the insert lands but the enqueue fails, the caller's find-or-create
  recovery path (`findBySourceEventId`) re-enqueues any row still `pending`.

## Connecting the Conversions API

Each Meta channel — Messenger, Instagram connected with Facebook login, and
WhatsApp — has an **Ads** tab with exactly two states: *not connected* (a
**Connect** button) and *connected* (dataset id, Test events, Disconnect). The
tab never asks Meta about permissions: Connect stores everything sending needs, so
there is nothing left to verify. Instagram Business Login accounts have no
Conversions API and show an explanation instead.

- **A separate token.** Connect runs an OAuth that asks only for the Conversions
  API permission and stores the result in the integration's encrypted
  `capiAccessToken`, never in the channel's own `auth`. `resolveCapiAccessToken`
  prefers it (`source: "manual"`), so the worker needs no scope check for such rows.
  - *Messenger*: a Facebook dialog for `page_events` + `pages_show_list`
    (`MESSENGER_CAPI_SCOPES`); the callback exchanges the code for the connected
    page's long-lived page token.
  - *Instagram*: `instagram_manage_events` + `instagram_basic` + `pages_show_list`
    (`INSTAGRAM_CAPI_SCOPES`); the callback stores the linked page's token.
  - *WhatsApp*: an Embedded Signup v4 popup opened with the `capiConfigId` set on
    the WhatsApp platform credential (Admin → Platform credentials; leave it empty
    and Connect explains that it is not configured). The code is exchanged for a
    token that must belong to the integration's own WABA.
- **Dataset first, then store.** `metaConversionsService.connectCapiWithToken`
  settles the dataset with the new token — keeping a stored one the token can
  read, else creating or finding the linked one — and only then writes dataset id,
  token and a cleared disconnect flag in one update. If Meta refuses, nothing
  is stored — the worker treats a stored token without a dataset as "no scope" and
  drops the event for good, so a half-connected row must never exist. WhatsApp
  keeps the agency System User as the dataset creator, with the new token as its
  fallback.
- **The OAuth callback is an API boundary.** The state carries a single-use nonce
  that must match an httpOnly cookie set when Connect was pressed; the caller must
  be a super admin; the integration must belong to the workspace; and the page,
  Instagram account or WABA is matched against the *stored* ids, never against
  anything in the state (`completeMetaCapiConnect`). A missing or stale nonce sends
  the admin back to the Ads tab with a "try again" toast.
- **Rows connected before this existed** carry no token of their own and keep
  working unchanged. `resolveCapiConnection` reads stored columns only: a dataset
  plus the stored `hasCapiScope` flag (WhatsApp is exempt from the scope) is
  connected; a Custom connection (token + dataset) is connected; a user disconnect
  always wins. A legacy Messenger/Instagram row that has a dataset but whose
  stored permission is missing or lapsed reads as `reconnect`: the tab keeps its
  dataset, Test events and Disconnect, and shows a Reconnect button (events are
  paused until it is used; the public API reports `capiConnected: false`). A row
  with no dataset shows Connect. Pressing Connect/Reconnect keeps the dataset the
  row already stores when the new token can read it, and otherwise uses the
  dataset Meta has linked to the page / account / WABA.
- **Agents.** The browser OAuth step is exempt from the public-API rule. Read the
  state from `*Channels.list` (`capiConnected`; `hasCapiScope` is a legacy flag) and
  disconnect with `*Channels.disconnectCapi`, which also removes the dedicated
  token. `*Channels.setCapiDataset` still clears a disconnect, but sending only
  resumes when `capiConnected` reads true afterwards.
- **Channel logins no longer request the permission** (`page_events`,
  `instagram_manage_events`). For WhatsApp, remove the Conversions API product from
  the main Embedded Signup configuration and create a dedicated configuration for
  `capiConfigId`. WhatsApp numbers that never pressed Connect keep the previous
  behaviour: the worker tries the WABA token and Meta's refusal is recorded as a
  failed event.

## Separate from the `sendMetaCapiEvent` / `MetaCapiEvent` pipeline

The flow step and Trigger action `sendMetaCapiEvent` — sharing one field
schema, `metaCapiEventFieldsSchema`
(`packages/flow-config/src/steps/send-meta-capi-event.ts`) — and the
`MetaCapiEvent` table (`packages/database/src/schema/meta-capi-event.ts`) are a
**different, unconditional** pipeline: it sends a configurable CAPI event to
Meta with no ad-attribution gate, and never writes `AdsConversionEvent`.
Trigger/flow workspaces that only use `sendMetaCapiEvent` see nothing on the
Ads dashboard funnel. The two pipelines share no tables or dedup state and are
intentionally kept apart; do not merge them.

### What the step/action sends

| Field | CAPI parameter | Notes |
|-------|-----------------|-------|
| `eventName` | `event_name` | Defaults to `LeadSubmitted`; which names are valid depends on `actionSource` (see below). |
| `actionSource` | `action_source` | Defaults to `business_messaging`; one of `business_messaging`, `email`, `phone_call`, `chat`, `physical_store`, `system_generated`, `other`. |
| `value` / `currency` | `custom_data.value` / `custom_data.currency` | Required for `Purchase`, optional for every other event; both accept a `{{variable}}` template. |
| `contentType` | `custom_data.content_type` | `product` or `product_group`. |
| `contentIds` | `custom_data.content_ids` | Comma-separated in the field, split into an array at the business boundary (`splitContentIds`); accepts a `{{variable}}` template. |
| `contentCategory` / `contentName` | `custom_data.content_category` / `custom_data.content_name` | Free text, up to 200 characters. |
| Contact identity | channel identity or `user_data` | See action-source paragraph below. |

`eventName` is validated against one of two catalogs
(`packages/utils/src/meta-capi.ts`): `business_messaging` only offers its 14
documented Business Messaging events (`metaCapiBusinessMessagingEventNames`,
e.g. `LeadSubmitted`, `Purchase`, `QualifiedLead`) and no custom names; every
other action source offers the 17 Meta Pixel standard events
(`metaPixelStandardEventNames`, e.g. `Lead`, `Purchase`, `Contact`) plus a
custom name up to 50 characters — a custom name can never reuse a
business-messaging event name, since that name is reserved for the other
catalog.

`business_messaging` is the default action source and identifies the contact
by their per-channel messaging id — Messenger page-scoped id, Instagram IGSID,
or WhatsApp `wa_id` plus `ctwa_clid`
(`apps/worker/src/integration/handlers/meta-conversions/send-meta-capi-event.ts`).
The WhatsApp `ctwa_clid` gate (`skipped_no_identity`) only applies to this
action source. Picking any other action source sends a non-messaging
conversion: it loses Meta's click-to-message ad attribution entirely and
identifies the person only via hashed customer information (`em`/`ph`/`fn`/`ln`/
`external_id`, produced by `packages/business/src/meta-conversions/hash-user-data.ts`).
`website` and `app` are intentionally not offered as action sources — Meta
requires `event_source_url` + `client_user_agent` for website events and
`app_data` for app events, none of which a messaging-driven flow/trigger step
can supply.

### Dedup, invalid templates, and Test events

- **Dedup / `event_id`**: `metaConversionsService.buildSourceKey` is the
  `MetaCapiEvent.sourceKey` and is sent to Meta as `event_id`. Only WhatsApp
  `business_messaging` events dedup per contact per UTC day (Meta caps CAPI at
  one event per click-to-WhatsApp ad); every other channel / action source gets
  a unique id per fire, so two Purchases on the same day are two conversions.
- **Invalid resolved templates**: a `{{variable}}` that resolves to something
  the business schema rejects (e.g. `value` → `"250abc"`) is recorded in the
  workspace **Error Log** (provider `meta-conversions`, with the resolved
  values) and the flow step takes its error branch. This is the user's
  configuration problem, so it is surfaced next to Meta-side send failures
  rather than only in worker logs.
- **Test events**: each channel's CAPI tab has a *Test events* card. Saving a
  Meta `test_event_code` (Events Manager → Test events) stores it on the
  integration row (`capiTestEventCode`); while set, the worker sends it with
  every event of that integration, so Meta shows the full payload under Test
  events and does not count the events in reporting. *Send test event* opens a
  dialog asking for the person's messaging id for that channel
  (`page_scoped_user_id`, `ig_sid`, or `ctwa_clid` — Meta's Test events tab
  hands out sample values via *Messaging → channel → Graph API Explorer*) and
  `metaConversionsService.sendTestEvent` posts one sample `Purchase` (100 USD)
  synchronously with that id. It never reads a stored contact, never sends
  hashed customer data, and never writes a `MetaCapiEvent` row, so a test can
  neither be attributed to a real person nor become a production conversion;
  the business layer refuses to send without a saved code. (Rows with
  `source = "manualTest"` predate this and are only historical.) Meta's Test
  events view lists only `_eventName` and `_valueToSum`; `content_*`
  parameters show up under *Sampled activities*.

## Manual signals (Inbox and public API)

A member or an AI agent can send one conversion signal about a contact by hand
(`source = "manual"` on `MetaCapiEvent`), through the same business function
(`sendManualEvent`, `packages/business/src/meta-conversions/manual-event.ts`).
The public API is `metaCapiEvents` (scope `ads`,
`apps/builder/src/features/meta-conversions/api/public.ts`; hidden MCP tools,
reachable through `search_tools` / `call_tool`):

| Operation | Route | Notes |
|-----------|-------|-------|
| `metaCapiEvents.create` | `POST /v1/contacts/{identifier}/meta-capi-events` | `201`. A `read_only` token is refused. |
| `metaCapiEvents.get` | `GET /v1/meta-capi-events/{id}` | Reads the stored outcome again; `read_only` tokens may call it. |

- **Events.** Only the list in `metaCapiManualSignals` (`packages/utils/src/meta-capi.ts`):
  `Purchase` and the `Order*` events need `value` (a positive plain decimal, string or
  number) and optionally `currency` (ISO 4217; default = the workspace's target-country
  currency); they also take an optional `orderId` (1 to 200 characters after trimming,
  stored in `MetaCapiEvent.orderId` and sent as `custom_data.order_id`, Meta's "order ID
  for this transaction as a string"; Meta documents no length limit, so 200 follows the
  `contentName` limit). Send the same `orderId` on every event of one order (Purchase,
  OrderCreated, OrderShipped, ...) so Meta can link its lifecycle; Meta does not
  de-duplicate on it. Blank means none; a longer one is `metaCapiOrderIdInvalid` 422.
  `LeadSubmitted` ignores `orderId` and needs `email` or `phone` (a local phone number is read with
  the workspace's target country). `create` and `get` echo the stored `orderId` (null when
  none), so an agent can confirm which order a stored event belongs to. Flow steps and
  trigger actions do not set it. A replay with the same idempotency key and a different
  `orderId` is a conflict like any other changed field. Identifiers are hashed on the server and never
  returned. A manual event is never capped per UTC day, not even on WhatsApp.
- **Inbox choice.** `inboxId` is optional; without it the contact's most recent inbox is
  used (`conversationService.findByContactWithInboxes` then `resolveContactInboxForConversation`,
  the same inbox choice as `contacts.sendMessage` but read-only: `resolveContactInboxForSend`
  would open an email thread for an SMTP inbox). The event is stamped with that conversation.
  Only workspace API tokens and MCP OAuth reach these routes: they are not in
  `MOBILE_MEMBER_ROUTES` and no member scope grants `ads`, so a mobile member token gets 403.
  `createdById` is therefore null for API-sent events (the Inbox sets it). The handlers still
  apply the `contactIdFor` member scope as a fail-safe.
- **Refusals** (declared errors, nothing is stored): `metaCapiSignalNotManual` 422,
  `metaCapiChannelUnsupported` 422 (not Messenger/Instagram/WhatsApp, or Instagram Business
  Login), `metaCapiNotConnected` 409, `metaCapiReconnectRequired` 409,
  `metaCapiClickIdMissing` 409 (WhatsApp contact without a click-to-WhatsApp ad click),
  `metaCapiValueInvalid`, `metaCapiCurrencyInvalid`, `metaCapiOrderIdInvalid`, `metaCapiIdentifierRequired`,
  `metaCapiEmailInvalid`, `metaCapiPhoneInvalid` (all 422).
- **Idempotency.** Body `idempotencyKey` (trimmed, 1-255 characters; the CLI cannot send
  headers) is hashed into the event's `sourceKey` (`manual:{sha256}`). A repeat with the
  same payload and inbox returns the stored outcome with `duplicate: true` and never sends
  again (even when that outcome is `failed`, or `sending` because the first request is still
  running); the same key with another
  payload, or for another inbox of the same channel, is `metaCapiEventIdempotencyKeyConflict`
  409. Keys are per channel (the unique index is workspace + channel + `sourceKey`), so the
  same key on Messenger, Instagram and WhatsApp sends three events. A replay is answered before the
  connection check, because the first attempt was already accepted. The generic
  `Idempotency-Key` header works as a second layer (it replays the stored HTTP response
  for a short time), and, when no body key is sent, it is also made durable: the handler
  derives the event key from the header plus the calling credential (`header:{sha256}` of
  `apiCredentialId:header`, `features/meta-conversions/lib/header-idempotency-key.ts`), so a
  retry after the 5-minute in-flight claim expired, or while Redis is down, still finds the
  first event. Two tokens sending the same header value never share an event. The body key
  wins when both are sent. Without any key every call sends a new event.
- **Delivery is synchronous, with no queue and no retry.** The Inbox action and `create`
  call Meta inside the request (`deliverClaimedMetaCapiEvent` in
  `packages/business/src/meta-conversions/delivery.ts` with the `immediate` policy; the
  worker uses the same core with the `queued` policy) and return the final result, so the
  caller knows at once whether it worked. The row is inserted already claimed
  (`capiStatus = "sending"` with a claim token), so a manual event is never `pending`
  and the sweep never redrives it. The Graph call is bounded by
  `MANUAL_SEND_TIMEOUT_MS` (10 s); the request also loads the integration, contact and
  workspace and may provision a dataset, so budget about 15 s.
- **Statuses.** `sent` (`sentAt` set) reached Meta. `failed` and `skipped_*` are final and
  carry a `failureReason`; after one, send again with a new key. `sending` is seen on a
  replay that arrives while the first request is still running, or on a first response when
  the delivery threw after the send started (the outcome is read back from the stored row,
  never rejected, so a retry cannot double-send); a request that crashed
  mid-send leaves a `sending` row that the sweep ends as `failed` + `outcomeUnknown` after
  15 minutes.
- **`failureReason`** (derived, never the raw Graph error): `notConnected`, `noClickId`,
  `deliveryFailed` (Meta refused the event or could not be reached: not sent, not retried), `outcomeUnknown` (the request to Meta got no answer, e.g. a timeout,
  so Meta may already have the event; Meta does not de-duplicate business-messaging
  events, so it is never resent automatically: check Events Manager before sending again),
  `expired` (flow/trigger events only). `deliveryFailed` and `outcomeUnknown` each write one
  Error Log row (`failFromError`); the data-missing codes (`integrationNotFound`,
  `contactInboxNotFound`, `contactInboxWorkspaceMismatch`) are
  recorded by `failWithCode` without one (they also read as `deliveryFailed`), and so are
  the sweep's `expired` and `outcomeUnknown` and its `manualEventNotDelivered` (a guard that
  ends a manual event found pending, which the manual path never creates). Responses never include `userData`, `capiError` or
  `createdById`. Only manual events are readable by `get`; a flow or trigger event,
  another workspace's event, or an unknown id is 404.
- **Blocked owner.** The manual path has no `withBlockedOwnerGuard` (invariant 15 is for
  jobs, where a bare return avoids retries): a frozen workspace is refused by the entry
  point (`workspaceActionClient` refuses expired trials) so the caller sees the error
  instead of a silently skipped send.
- **Scope cache.** A manual send trusts the stored CAPI scope state (the same state the
  connection check reads) and does not refresh it against Meta, to stay inside the request budget.
- **Deploy order.** Apply the migration first, then roll the worker out completely, then
  the builder. The sweep's redrive of a stranded WhatsApp event assumes no old-version worker
  is still consuming integration jobs: during a rolling worker deploy an old worker that
  re-enqueues the same event while a redrive runs could send it twice.

## Where Ads dashboard metrics come from

**Scope of a per-channel Ads section.** The section's channel is fixed by its route; the
Analytics dashboard's shared Inbox filter (`inboxIds` URL param) narrows it: each selected
inbox is mapped to this channel's integration bound to it
(`resolveSelectedIntegrationIds`), inboxes of other channels are ignored, and none
selected means every connected integration ("All accounts"). Totals, the daily series and
the ad-account list aggregate exactly the selected integrations (`integrationIds` on the
ads analytics scope; the single `integration*Id` inputs still work for the public API and
CLI). The "All ad accounts" filter has no shared equivalent and stays in the section. The
older `channelAccount` / `account` link params apply only while no inbox is selected and are
dropped when the shared selection changes. The CSV export and retarget follow the
integration only when exactly one is selected; with several they cover the whole channel.
Changing the shared selection re-renders the server page (`shallow: false`).

The Ads dashboard (`apps/builder/src/features/ads/components/ads-analytics-view.tsx`)
merges two sources per request, not one:

- **Leads / Purchases / Revenue / CAPI delivery status** — read straight from the
  `AdsConversionEvent` table (all three `source` values combined; the funnel and
  export queries do not filter by `source`).
- **Spend / impressions / clicks** — fetched live from the Meta Graph API
  (`getCachedAdAccounts` / `getCachedAdInsights` / `getCachedDailyAdInsights`,
  `apps/builder/src/features/integration-facebook-ads/queries`), short-lived-cached
  to stay under Graph API rate limits, never persisted to our own tables.

`mergeAdsAnalytics` (`apps/builder/src/features/ads/lib/merge-analytics.ts`) joins
the two by ad id/date so a single dashboard row shows both "what we recorded" and
"what Meta reports," even though they come from different systems on different
freshness guarantees.
