# Ads conversion tracking

ChatbotX attributes chatbot conversations back to the Meta ad that started them —
**CTWA** (Click to WhatsApp), **CTM** (Click to Messenger), and **CTID** (Click to
Instagram Direct) — and reports Leads/Purchases/Revenue on the Ads dashboard, with
delivery back to Meta via the Conversions API (CAPI) so ad platforms can optimize
against real chatbot outcomes.

The Ads section that shows these numbers (pages, permissions, reporting API) is documented in `docs/ads.md`.

Managing it day to day (Overview, Events, Sources, Destinations, imports, the
public API for all of it, storage and retention) is documented in
`docs/conversions.md`. This file keeps the engines: attribution, Auto send rules,
flow and trigger Meta steps, the order de-dup ledger and manual signals.

## The model

| Concept | Where | Notes |
|---------|-------|-------|
| Attribution | `ContactInbox.referral` (`jsonb`, `packages/database/src/schema/contact-inbox.ts`) | Captured off the inbound webhook. WhatsApp carries `ctwaClid`; Messenger/Instagram carry `adId` + `source: "ADS"` (a `SHORTLINK` `source` means an organic ig.me link, never ad-attributed). Two partial indexes back the attribution lookups: `ContactInbox_referral_ctwaClid_idx` and `ContactInbox_referral_adId_idx` (the latter scoped to `source = 'ADS'`). |
| Rule | `AdsConversionRule` (`packages/database/src/schema/ads-conversion-rule.ts`) | Workspace-configured "when X happens on this integration, record a lead/purchase" — trigger kinds `templateSent`/`tagApplied`/`keywordMatched`/`contactReplied`/`orderStatus`/`contactInfoProvided`. Configured on Conversions → Sources (`/conversions/sources`); the old hidden `/dashboard/ads/conversion-events` and `/ads/conversion-events` routes redirect there. |
| Event | `AdsConversionEvent` (`packages/database/src/schema/ads-conversion-event.ts`) | One row per recorded conversion. `source` is `automatic` (Meta's own webhook-reported event, WhatsApp only), `rule` (an `AdsConversionRule` fired), or `trigger` (a Trigger automation action fired — see below). `eventType` is `lead` or `purchase`; `capiStatus` tracks CAPI delivery (`pending`/`sent`/`failed`/`skipped_no_scope`/`skipped_region`). |

## Ad touch history

`ContactInbox.referral` is a mutable snapshot of the **last** ad a contact came from;
a newer ad replaces it. Every ad click is also appended to `ContactReferralEvent`
(`packages/database/src/schema/contact-referral-event.ts`), one immutable row per
touch, so a contact who clicked ad 1 and, days later, ad 2 keeps both.

| Concept | Where | Notes |
|---------|-------|-------|
| Writer | `contactReferralEventService.recordAdTouches` (`packages/business/src/contact-referral-event/`) | Called from `contactInboxService.updateTracking` whenever a referral is persisted. Every channel that persists a referral (WhatsApp, Messenger, Instagram, Zalo's Google click, TikTok's Click-to-Message ad) is covered by that one hook. The log is secondary: inside a caller's transaction (the inbound message path) the write runs in a savepoint and a failure is logged without failing the message, because a retry would find the message stored and skip its automation. The Zalo profile lookup uses `contactInboxService.updateTrackingAtomic`: its snapshot and the touch commit together, so a failed touch leaves the snapshot unchanged and a later lookup retries (a click already in the snapshot is not offered again). |
| Dedup | `dedupKey`, unique per `(workspaceId, contactInboxId, dedupKey)` | A click id when the touch has one (`ctwa:`, `gclid:`, `gbraid:`), otherwise `ad:<adId>:<message id or provider timestamp>`, so a webhook retry is a no-op but a second click of the same ad is a new touch. A TikTok touch is keyed on the click time rounded down to the second (the webhook reports milliseconds, the conversation list seconds), so both report one click as one touch. A Zalo profile lookup returns the same gclid on every read, so its click id alone is the key. |
| What counts | `toAdTouches` (`ad-touch.ts`) | The same paid-ad test as attribution (`resolveAdReferral`: `ctwaClid`, or `adId` with `source: "ADS"`) plus a Google click, plus a TikTok ad click (`isTiktokAdReferral`: `source: "TIKTOK_ADS"` with an `adId`, provider `tiktok`). An organic referral (ig.me shortlink, ref link, TikTok.me link) is skipped. A touch can have no `adId` (a Zalo Google click); it is kept, never given an invented id. |
| Time | `occurredAt` | The carrying message's time (or the webhook's own timestamp for a referral-only delivery). For a Google click that is when the message arrived, not when the user clicked. For a TikTok ad it is when the user clicked, to the second. |
| Conversion link | `AdsConversionEvent.referralEventId`, `GoogleAdsConversionEvent.referralEventId` | Names the touch a conversion is credited to: the touch of the click it carries, or, for a Messenger/Instagram ad with no click id, the latest touch of that same ad. Attribution itself is unchanged; the `adId`/`ctwaClid`/click-id snapshots stay authoritative, and a contact whose ad predates the log has a null link. |
| Reads | `contacts.listAdReferrals`, `ads.referralStats`, `ads.listReferralAds`, the `{{ad_ids}}` / `{{ad_id}}` system fields, the "Clicked ad" filter | See below. |

**One Messenger click, two deliveries.** When the customer clicks an ad and then writes,
Meta can send a `messaging_referrals` event and repeat the same ad in `message.referral`,
with no click id to join them. Both are stored, under different `dedupKey`s. The contact's
ad history (`listAdTouchesByContact`: the inbox panel and `contacts.listAdReferrals`) lists
them once: a message's touch is hidden when the referral event of the same chat and ad is
within 30 seconds. The other readers are distinct, latest or existence reads; a new reader
that counts rows must apply the same rule. The ad's `ref` runs once too: `runRef` is
deduplicated for 10 seconds per chat and ref, for ads only.

**Pending click (no click lost on a crash).** The touch is written after the message is
saved and only for a new message, so a worker that stopped in between would lose the click:
the retry finds the message stored and skips it. Before the save, a message that carries an
ad referral and has a `sourceId` (and is not outgoing) first writes a `PendingAdClick` row
(unique per contact inbox and `sourceId`; a retry or duplicate delivery keeps the first). The
live touch write deletes the row in the same transaction. A failed row write is logged and
never stops the message. A repair job (schedule queue, every minute) takes rows older than
5 minutes, finds the stored message by contact inbox and `sourceId`, and records the touch
with that message's own key and time, so a click already logged is not added twice; it is
idempotent and runs per workspace only for an unblocked owner. A row 24 hours old (longer than the incoming-message job's retries) is deleted at
the end of each run, after the repair pass, whatever became of it (no message, frozen workspace, a failing write).
A redelivery, or a retry after a worker stopped, finds the message already stored: it logs the touch right then with the stored message's key and time (a touch already logged adds nothing) and removes the row, so the repair job is only the last resort.
Pending rows are work items of the repair job: reports, conversions, filters and the contact
panel never read them, and they are deleted with the contact and the workspace. A click is
still lost if both the live write and the pending write fail (both are logged).

There is no backfill: history starts when the writer ships.

### TikTok Click-to-Message ads

TikTok sends `im_referral_msg` (on the `DIRECT_MESSAGE` webhook subscription the
channel already has) when a user enters the DM from a Click-to-Message ad or a
TikTok.me link, usually before writing anything
([docs](https://business-api.tiktok.com/portal/docs?id=1832190670631937)).

- **Path.** `handleReferralEvent` (`integrations/tiktok/src/handlers/webhook.ts`)
  queues it as an `incomingMessage`; `receiveMessage` returns a referral-only
  delivery (`toTiktokReferralDelivery`, `handlers/message/referral.ts`): no
  message, the customer (`from_user.id`, the same id as on `im_receive_msg`), the
  referral and the click time. The worker then follows the Messenger
  `messaging_referrals` path: a new contact is opened (labelled `ads`, or
  `botLink` for a TikTok.me link), the referral is merged into
  `ContactInbox.referral` and the touch is logged.
- **Stored referral.** An ad: `source: "TIKTOK_ADS"`, `adId`, `adTitle` (the ad
  name), `sourceUrl` (the post's `embed_url`), `sourcePlatform: "tiktok"`,
  `advertiserId`. A TikTok.me link: `source: "TIKTOK_SHORTLINK"` and its `ref`.
  An unknown source or an ad without an id is dropped at the webhook. Ad ids are
  quoted before `JSON.parse` in case TikTok sends them as numbers.
- **Never a Meta ad.** `TIKTOK_ADS` is deliberately not in
  `PAID_AD_REFERRAL_SOURCE`, so `resolveAdReferral`, the `fromCtwaAd` filter,
  CTWA retarget audiences, the Meta Ads dashboard and CAPI attribution ignore it.
  The channel-agnostic readers of the touch log pick it up: the contact's Ads
  history (`contacts.listAdReferrals`), `ads.referralStats`, `ads.listReferralAds`,
  the "Clicked ad" filter and `{{ad_id}}` / `{{ad_ids}}`.
- **In the Inbox.** The conversation list shows a "TikTok Ads" pill (its own,
  never the Meta CTWA/CTM/CTID one; tooltip: the ad name); the open chat shows a
  strip "Came from TikTok ad: <name>" with the ad id and, when TikTok gave an
  `embed_url` on `*.tiktok.com` (https only), a "Watch video" dialog with the
  player in a sandboxed iframe. A private video has no link, so only the name
  and id show. The list carries `contactInboxes[].tiktokAdReferral`
  (`{ adId, adTitle, sourceUrl }`, `resolveTiktokAdReferral` in
  `@chatbotx.io/utils/referral`), never the raw referral.
- **AI Agent.** A TikTok ad with a name is an ad-context candidate like a Meta
  one; the copy is read from the TikTok touch log (`adContextProvider`), within
  the same 72-hour window.
- **Flow step "Send TikTok event"** (`sendTiktokEvent`): a standard event
  (`Purchase`, `Lead`, `Contact`, ...), an optional value + currency and an
  optional order id, sent through the TikTok Events connection below
  (`recordTiktokContactEvent`). The contact is matched by the SHA-256 of their
  phone and email (`noCustomerIdentity` without either), so it is offered on
  every channel. One event per order id for that step; without one, per run
  (job retries share the key). Errors: `tiktok_events_not_connected`,
  `tiktok_events_no_customer_identity`, `tiktok_events_invalid_value`,
  `tiktok_events_record_failed`. Events show in the TikTok Events list. Not a
  Trigger action yet.
- **Ad-event steps per channel.** The Actions menu offers Send Meta CAPI event
  only on Messenger / Instagram / WhatsApp nodes and Send Google Ads conversion
  only on WhatsApp / Messenger / Zalo (`AD_EVENT_STEP_CHANNELS`, from
  `metaCapiChannelValues` / `GOOGLE_ADS_CHANNEL_VALUES`); omnichannel and unset
  nodes offer both with a note naming the channels. A step already placed on
  another channel is kept, still publishes, and shows "will be skipped".
- **Not yet.** TikTok's events for this ad type ("Messaging Events API") are a
  partner beta with no public spec, so nothing is reported back to TikTok from a
  touch; orders still go through the Events API below.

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

- **Attribution gate**: for a rule with `audience: adAttributed` (the default),
  no `ctwaClid` (WhatsApp) or ad-referral (`adId` + `source: "ADS"`,
  Messenger/Instagram) on the contact inbox is a silent no-op. An `everyone` rule
  also records organic conversations; ad reports leave those rows out (see "Rule
  audience").
- **Dedup and frequency**: `insertIgnoreDuplicate` on a deterministic `sourceEventId`.
  A rule on a tag, keyword, reply or template has a `frequency`: `oncePerDay` (default,
  the original behavior) is one conversion per contact-inbox per **UTC day of the
  occurrence's own time** (never the worker's clock, so a redelivery after midnight keeps
  its key; the UTC day is kept, not the workspace time zone, because stored keys are UTC
  days and a change would re-send at deploy); `everyOccurrence` keys on the occurrence's
  persisted id (the message id, or an id minted with the tag link) so every real
  occurrence is a conversion and a replay of one is not. Order and contact-info rules have
  their own once-only identity and reject `frequency` (`frequencyNotSupported`).
- **Durable occurrences**: the pending row of a tag, keyword, reply or template rule is
  stored by `recordRuleOccurrences` (`ads-conversion/rule-occurrences.ts`) in the
  transaction of the write that made the occurrence happen: the `ContactToTag` insert
  (every attach path, one transaction), the persisted inbound message
  (`contactReplied`, stored as the last step of the inbound job, also for a redelivered message; a comment is never a first reply, so a first-reply-only rule fires on a contact's first direct message even after they commented), the
  keyword match (before the reply is dispatched). A failure fails that write and the job
  retries. The send is queued after the commit and `adsConversionPendingRedrive` delivers
  a row whose queueing was lost. No cache sits in front of the rule read: a stale "no
  rule" would commit an occurrence without its row, so a source costs one indexed rule
  query. A delivered template (`templateSent`) is the one occurrence that cannot share a
  transaction (the provider accepted it before anything could be written): it is stored
  right after acceptance with a few retries and never throws, because failing the job
  would send the template again.
  `templateSent` was switched off by #1302 only to save one queue job per template send
  while the engine was hidden; it is back, without any follow-up job.
- **Delivery**: every stored row has the existing `sendConversionEvent` worker job
  (`apps/worker/src/integration/handlers/ads-conversion/send-conversion-event.ts`),
  keyed by the deterministic `ads-conversion-send-{eventId}` job id so retries are
  idempotent, queued after the commit; a row still `pending` is re-queued by the redrive.

## Connecting the Conversions API

Conversions API management lives in **Conversions → Destinations**
(`/conversions/destinations`, `docs/conversions.md`): a 5-step setup wizard, a
destination drawer (setup steps, Test events, Technical details, Disconnect) and
bulk connect (one Facebook confirmation for up to 50 Messenger Pages or Instagram
accounts; WhatsApp one number at a time). The channel's own **Ads** tab keeps only
a compact status card with "Manage in Conversions", and the OAuth return path goes
back to Conversions. The mechanics below are unchanged.

Each Meta channel — Messenger, Instagram connected with Facebook login, and
WhatsApp — is either *not connected* or *connected* (dataset id, Test events,
Disconnect). The connection never asks Meta about permissions: Connect stores
everything sending needs, so there is nothing left to verify. Instagram Business Login accounts have no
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
  the admin back to the Conversions destination (setup wizard) with a "try again" toast.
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
- **Custom connection (dataset ID + access token).** The wizard's "Advanced" option and
  the drawer paste a dataset ID and a Conversions API token; the same operation is the
  public `{channel}Channels.connectCustomCapi` (`PUT /v1/{channel}-channels/{id}/capi/custom-connection`).
  It checks the pair with Meta first and stores nothing on a refusal (`invalidToken`),
  needs a `full` token with scope `ads`, is limited to 5 attempts a minute per workspace
  (shared with the browser, `rateLimited`), is audited with the member or token id, is exempt
  from the `Idempotency-Key` replay, and never returns, logs or stores the token in clear.
  The connection method (`facebookLogin` or `customDataset`) is stamped on the integration.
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

## Managing Auto send rules (public API)

Rules are configured on Conversions → Sources and through the `ads` router (scope `ads`):
`ads.listRules` / `getRule` / `createRule` / `updateRule` (PATCH; `enabled` alone toggles) /
`deleteRule`, plus `ads.suggestRules` (rules your other destinations use that this one lacks),
`ads.listRuleStats` (30-day sent / skipped / failed per rule, `mainSkipReason`, last sent, last
editor), `ads.batchCreateRules` (the same rule on up to 50 `destinationKeys`; `dryRun` answers
`wouldCreate` / `alreadyExists` / `rejected`) and `ads.testRule` (Meta with a test code (also shown in Test events; Meta may use it for ad measurement),
`confirm_outbound`). A rule is bound to a destination with `destinationKey`; `updateRule` takes
`expectedUpdatedAt` and answers 409 `ruleVersionConflict` when someone else changed it; create and
update replies carry `duplicateWarnings`. Full reference: `docs/conversions.md`.

For rule values, only `valueSource: fixed` carries `value` and `currency` (both
required). `none` and `orderTotal` carry neither. An `orderTotal` occurrence takes
both fields from the order, so its rule must not pin a currency; PATCHing a rule
to `orderTotal` clears any former fixed value and currency.

### Rule audience

Every Auto send rule has an `audience`, returned by list, get and suggestions
and accepted by create, update and batch (public API, CLI, MCP):

- `adAttributed` (default, and every rule that existed before the field): only
  customers who came from an ad.
- `everyone`: every customer of the destination, also people who messaged on
  their own.

In the rule dialog it is its own section, "Send for", with one switch, "Only ad
customers": on is `adAttributed` (new rules), off is `everyone`. The rule's
sentence ends with "every customer" for `everyone`.

WhatsApp rules (business-messaging events need `ctwa_clid`) and Facebook lead ad
rules only accept `adAttributed`; anything else answers `audienceNotSupported`
(per destination in a batch). The dialog keeps the switch on and disabled there
and says why.

Saving an `everyone` rule is a plain save: no other rule changes. The Inbox
order Purchase is itself such a rule, created by the release migration
(`docs/conversions.md`, "Deploy notes"). An every-customer order rule records on
the order's own conversation, an ad-only rule on the contact's chats an ad
reached.

### Order source

An order-status rule can be narrowed to the orders of some sources (`trigger.sources`:
`webshop`, `api`, `manual` for Inbox orders, `shopify`, `woocommerce`). Omitted
or empty means every source, as every rule without the field. The dialog's "Order
source" list sits with the order states (default "All sources"), and the rule's
sentence names the sources it is narrowed to.

**Ad reports count only ad-caused rows.** Because an `everyone` rule records
organic customers too, reports about ads (results per ad and campaign, the funnel
and its export, retargeting audiences and the "Ad conversion" contact filter)
count a row only when it has an `adId` or belongs to a channel
whose rows always come from an ad (`adCausedPredicate`,
`packages/database/src/queries/ad-referral.ts`). The Conversions lists, rule
figures, delivery and dedup keep counting every event.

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

- **Dedup / `event_id` and `frequency`**: `metaConversionsService.buildSourceKey`
  is the `MetaCapiEvent.sourceKey` and is sent to Meta as `event_id`. The step
  / action has an optional `frequency`: `everyRun` or `oncePerDay`. Absent
  keeps the default: `oncePerDay` only for WhatsApp with the
  `business_messaging` action source (Meta caps CAPI at one event per
  click-to-WhatsApp ad), `everyRun` for everything else.
  - `oncePerDay` key: `{flow|trigger}:{stepId|triggerId}:{contactInboxId}:{YYYYMMDD}`
    (unchanged from before). The UTC day is the day the running job was due
    (`jobScheduledAt` = BullMQ `timestamp + opts.delay`), identical on every
    retry, so a retry across UTC midnight keeps its key; a job the queue
    delayed past midnight keys the day it was scheduled for. Flow
    continuations and state branches use their own job's time; a wait that
    resumes uses the wait's due time (`triggerAt`), a sequence send and a
    delivery-status postback use their job's, and a resumed heavy step
    keeps the day of the job that started it (`scheduledAt` rides the heavy
    continuation as epoch ms). The clock is used only where no queue job
    exists: a datetime trigger fired by the scheduler tick.
  - `everyRun` key: `...:run-{occurrence}` where the occurrence is the flow
    execution key plus the node's visit count (`{jobId}:{timestamp}:v{n}`; a
    deliberate loop is a new occurrence each pass), or the trigger's
    `occurrenceKey` (`trigger:{jobId}:{timestamp}:{triggerId}:{actionIndex}`,
    so two send actions of one trigger differ). A retried or replayed job
    reuses it and collapses into the event it already stored. A run with no
    durable job id falls back to a random key.
  - Known limit (all flow step types, not only this one): when a parent job
    stalls or crashes after enqueueing its next-node continuation and runs
    again, the engine enqueues a second continuation with a new job id, which
    is a new execution key and therefore a second `everyRun` event. The
    next-step continuation already carries the parent's key; the next-node one
    deliberately does not, because the key is also the identity for the
    leaderboard step, `evaluateDecision`'s deterministic branch choice and the
    heavy-step parent job id, which a loop back into a node would collapse.
    Use `oncePerDay` (or an order-based send, deduplicated per order) where a
    duplicate matters.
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
  events. Meta may use these events for targeting and ad measurement; remove
  the code after testing. *Send test event* opens a
  dialog asking for the person's messaging id for that channel
  (`page_scoped_user_id`, `ig_sid`, or `ctwa_clid` — Meta's Test events tab
  hands out sample values via *Messaging → channel → Graph API Explorer*) and
  `metaConversionsService.sendTestEvent` posts one sample `ViewContent` (no
  value) synchronously with that id. It never reads a stored contact, never sends
  hashed customer data, and never writes a `MetaCapiEvent` row, but Meta still
  receives a real event and counts it in the dataset's reports (a test code does
  not exclude it), which is why the sample is never a `Purchase`. Every test send
  (this one, an Auto send rule test, an offline or import test) logs
  `Meta CAPI test event sent` or `Meta CAPI test event failed` with the dataset,
  event id, name and value (`withCapiTestSendLog`), so support can match Meta's
  totals;
  the business layer refuses to send without a test code. (Rows with
  `source = "manualTest"` predate this and are only historical.) Meta's Test
  events view lists only `_eventName` and `_valueToSum`; `content_*`
  parameters show up under *Sampled activities*.

## One event per order (`orderEventDedup`)

`Workspace.orderEventDedup` (`oncePerOrder`, the default, or `perSource`) decides whether
one order's occurrence reaches a destination once however it is sent. Read and change it
with `conversionSettings.get` / `conversionSettings.update` (scope `ads`).

- `oncePerOrder`: the `ConversionOrderOccurrence` ledger holds one row per
  `(workspace, channel, Meta resource, order, internal event)`. The Meta resource (Page,
  Instagram account, WABA), not the integration id, is the destination, so deleting and
  reconnecting a channel never frees a key and two destinations are two keys. The row is
  written in the transaction of the event it admits, by `insertIgnoreDuplicateOrAlreadySent`
  (Auto send rules) and `insertManyIgnoreDuplicateOrAlreadySent` (manual and flow sends,
  `conversionEvents.send`): the event row goes in first, then the ledger row; a lost key
  deletes the just-inserted event row (never visible) and answers `alreadySent` with the
  holder (`by`, `eventId`). Racing writers queue on the ledger's primary key, so exactly one
  event and one ledger row exist. Resend and retry never touch the ledger (the explicit
  "send it again"), and neither do test events, custom event names, or events with no
  ChatbotX order (a file import's free-text order id is not ledgered; an import row that names the order's number in the `orderNumber` column is, exactly like the offline API).
- `perSource`: today's behaviour, no ledger write. Switching to `oncePerOrder` does not
  re-examine events `perSource` already sent.
- **Takeover.** A held key is not forever. `conversionOrderOccurrenceRepository.admit`
  (one predicate, `holderIsReplaceable`, also behind the previews' `findBlockingHolders`)
  lets a new event take the key over when the holder is provably NOT in Meta's live data:
  failed with any reason except `capi:outcomeUnknown` (answered, never sent, expired),
  any `skipped_*`, sent with a test code (history `isTest`), or gone from both the working
  table and history while the key is younger than the raw history. Never replaced: `pending`,
  `sending`, sent live, failed `outcomeUnknown` (it may have reached Meta; only an explicit
  resend of an `mc_` event may risk a duplicate), or gone with an older key (it may have been
  sent live and pruned with its history). Lock order: ledger rows (key order), then the holder
  working rows (id order); a send's terminal write, a retry and the prune take only the
  working row, so one side waits for the other and the predicate is read after the winner
  committed. A taken-over failed Meta event is deleted (history keeps it) so a retry cannot
  send the order twice. Two new sends against one takeable key: exactly one takes it.

Order events (`orderStatus` Auto send rules) are recorded inside the order's own
transaction (`place`, `transition`, `syncExternal`, the payment) by
`adsConversionService.recordOrderOccurrences`, queued after the commit, and delivered by
`adsConversionPendingRedrive` when that queueing is lost. A history sync (`announce = false`)
marks the mirrored order `silentlySyncedAt`; the first live write announces what it
swallowed (while Meta still accepts an event that old) and clears the marker.

## Manual signals (Inbox and public API)

A member or an AI agent can send one conversion signal about a contact by hand
(`source = "manual"` on `MetaCapiEvent`), through the same business function
(`sendManualEvent`, `packages/business/src/meta-conversions/manual-event.ts`).
The public API is `metaCapiEvents` (scope `ads`,
`apps/builder/src/features/meta-conversions/api/public.ts`; hidden MCP tools,
reachable through `search_tools` / `call_tool`):

| Operation | Route | Notes |
|-----------|-------|-------|
| `metaCapiEvents.create` | `POST /v1/contacts/{identifier}/meta-capi-events` | `201`. A `read_only` token is refused. `confirm_outbound` for MCP. |
| `metaCapiEvents.get` | `GET /v1/meta-capi-events/{id}` | Reads the stored outcome again; `read_only` tokens may call it. |

- **Conversions additions.** Name the event with `eventName` (the Meta name) or `event` (the
  friendly name such as `purchase`, `lead`), exactly one (`eventSelectionInvalid`). `orderNumber`
  fills value, currency and lines from one of the workspace's orders. `occurredAt` (never in the
  future, at most 7 days back: `eventInFuture`, `eventTooOld`; omitted = now, or the time the order
  reached that status). `dryRun: true` stores and sends nothing and answers `ready` with the
  `issues` that would stop it (`orderEventAlreadySent` included); `testEventCode` sends the same
  event to Meta with a test code (also shown in Test events; Meta may use it for ad measurement) (answer `dryRun: true, ready: true, testSent: true`; Meta
  refusing it is `testEventFailed`, a bad code `testEventCodeInvalid`). A dry run and a test send
  reserve nothing, so an `Idempotency-Key` header with them is `dryRunNotIdempotent` /
  `testNotIdempotent`, and both count toward the `conversionEvents.send` limit (5 calls per 10
  seconds per workspace). The 201 is a discriminated union on `dryRun`. More refusals:
  `contactNotFound` 404, `contactNoConversation` 422, `destinationNotConnected` 409. For a customer
  who is not chatting with you use `conversionEvents.send`.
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
- **Deploy order (the manual-send release this section was written for).** That release
  applied its migration first, then rolled the worker out completely, then the builder.
  The order for the current Conversions release is different (migrations, then the builder
  with every old pod gone, then the worker, because an old builder rejects the new `sending`
  status): follow the deploy notes in [conversions.md](conversions.md#deploy-notes). The
  caveat below still holds for any release: the sweep's redrive of a stranded WhatsApp event assumes no old-version worker
  is still consuming integration jobs: during a rolling worker deploy an old worker that
  re-enqueues the same event while a redrive runs could send it twice.

- **Orders from the Inbox.** There is no separate order sender for Meta: an
  Inbox order reaches Meta only through an Auto send rule (by default the
  migrated "order accepted → Purchase" rule for `manual` orders, see "Order
  source" and `docs/conversions.md`, "Deploy notes").

## TikTok Events API (Inbox orders)

Open to every workspace: TikTok itself decides through the token a member
pastes.

- **Connection.** Settings → Integrations → TikTok Events: a member pastes the
  pixel code and an access token generated in Events Manager (the TikTok
  channel's login token cannot call the Events API). One row per workspace in
  `TiktokEventsConnection`; the token is stored encrypted (`{ accessToken }`
  through `encryptUtils`, like the manual Meta CAPI token, and like it not
  covered by `rotate:encryption-key`). An optional test event code sends every
  event as a test event; `tiktokEvents.sendTestEvent` sends one test
  `Purchase` to check the pixel and token.
- **Token check.** `tiktokEvents.connect` first sends an empty batch with the
  token (`checkTiktokEventsToken`, so no event is recorded). A token refusal
  (`isTiktokTokenRefused`: 40001, 40102, 40104, 40105) is 422
  `tiktokPermissionDenied` and nothing is saved; a network error or a busy
  TikTok saves the connection with `tokenVerified: false`. These codes come
  from TikTok's error list and are worth confirming against a live pixel.
- **Reconnect needed.** Whenever a send (an order event or a test event) gets a
  token refusal, `TiktokEventsConnection.tokenRefusedAt` is set and the
  connection `status` is `reconnectNeeded`; the event ends `failed` and is not
  retried. A new token (`connect`) or a send TikTok accepts clears it.
  `status` is `notConnected`, `connected`, `testMode` (a test event code is
  set) or `reconnectNeeded`.
- **Settings page.** Settings → Integrations → TikTok Events holds the
  connection and the order switches: status badge, pixel code, token (a refusal is shown under
  the field), test event code, a red alert while `reconnectNeeded`. Whether
  orders are reported is switched on the same page (`orderPurchaseEnabled`,
  `sendAllOrders`; `tiktokEvents.update`). The switches need the `ads`
  permission and are refused in a support session.
- **What is sent.** When `sendOrderSignals` runs (a manual order confirmed and
  paid), `sendOrderTiktokPurchase` reports the order while
  `orderPurchaseEnabled` is on (else `skipped` / `disabled`), if it came from a
  TikTok conversation, or any order when `sendAllOrders` is on. The event is a web
  event (`event_source: web`, the pixel code) named `Purchase`, with the
  order's total, currency, number and lines, and the buyer as SHA-256 of the
  E.164 phone (with `+`, the workspace's target country for local numbers),
  the normalized email and the contact id (`external_id`). A buyer with neither
  phone nor email is `skipped` (`noCustomerIdentity`).
- **Matching limit.** TikTok matches the buyer by phone and email only: there is
  no ad click id on TikTok messages yet. When the messaging-events permission
  arrives the click id can be added to the same payload.
- **Once per order.** `event_id` = `order-purchase-<orderId>` and the
  `(workspaceId, eventId)` unique key of `TiktokConversionEvent` keep one row
  per order; asking again answers the recorded row and how it stands.
- **One way to record.** The order `Purchase` and the flow step "Send TikTok
  event" both go through `recordTiktokEvent`
  (`packages/business/src/tiktok-events/record-event.ts`): it looks up the
  event id, builds the payload only for a new one, inserts it `pending` and
  queues the send. It answers a state: `queued` (the send job is waiting or
  running), `recorded` (stored, but the job could not be queued: the sweeper
  queues it), or `sent` / `failed` / `skipped` when an earlier record of the
  same event already finished; refusals (`notConnected`,
  `noCustomerIdentity`, `invalidValue`, …) are typed unions, not strings. A
  repeat of a `pending` event whose job is gone queues it again
  (`queueTiktokEventSend` removes a finished job with the same id first, so
  BullMQ's retained job cannot swallow the add). The flow step takes its
  success path for `queued`, `recorded` and `sent`, its error path for an
  earlier `failed` (`tiktok_events_send_failed`) or `skipped` one.
- **Stranded sends.** `sweepStrandedTiktokEvents`
  (`packages/business/src/tiktok-events/housekeeping.ts`) runs in the
  10-minute Conversions maintenance (`metaCapiHousekeeping` job): `pending`
  rows untouched for 10 minutes (partial index
  `TiktokConversionEvent_pending_updatedAt_idx`, 200 per run) get their send
  queued again unless a live job holds them; a row older than TikTok's 7-day
  event window ends `failed` (`expired`); a blocked workspace's rows wait.
  Every row it looks at is touched, so rows that need no work cannot fill the
  next batch.
- **Delivery.** The row is written `pending`, then the integration job
  `sendTiktokConversionEvent` (5 attempts, exponential backoff from 30 s)
  sends it. Rate limits, TikTok server errors and network failures are retried;
  another refusal, or the last attempt, ends `failed` with TikTok's code and
  message; a removed connection ends `skipped`. The send uses the pixel code
  stored on the row, never the connection's current one: if the pixel was
  switched since the event was recorded, the row ends `skipped`
  (`pixelChanged`) instead of reaching the new pixel. A `sent`
  row is never sent again.
- **History.** `tiktokEvents.listEvents` (newest first, cursor paging) and the
  settings page. Rows are drained with the workspace (`HEAVY_WORKSPACE_TABLES`);
  deleting the order or contact keeps the row (SET NULL).

| Operation | Route | CLI |
| --- | --- | --- |
| `tiktokEvents.getConnection` | `GET /v1/tiktok-events/connection` | `tiktok-events connection get` |
| `tiktokEvents.connect` | `POST /v1/tiktok-events/connection` | `tiktok-events connection create` |
| `tiktokEvents.update` | `PATCH /v1/tiktok-events/connection` | `tiktok-events connection update` |
| `tiktokEvents.disconnect` | `DELETE /v1/tiktok-events/connection` | `tiktok-events connection delete` |
| `tiktokEvents.sendTestEvent` | `POST /v1/tiktok-events/test-event` | `tiktok-events test-event` |
| `tiktokEvents.listEvents` | `GET /v1/tiktok-events/events` | `tiktok-events events` |

All use the `ads` token scope; the builder actions (workspace super admin)
call the same `tiktokEventsService` methods.

## Where Ads dashboard metrics come from

The Ads Overview (`/ads/overview`) and Ads page (`/ads/ad-performance`), their filters and the
redirects from the old `/dashboard/ads/*` URLs are described in `docs/ads.md`. In short:

- **Conversations, leads, purchases** are our own data (`AdsConversionEvent` for leads and purchases,
  all `source` values together).
- **Spend, impressions, clicks** come from the Meta Marketing API through cached report snapshots.

The public analytics endpoints and the CSV export keep their per-integration inputs
(`integration*Id`). `mergeAdsAnalytics` (`packages/business/src/ads-analytics/merge.ts`) joins our
counts with Meta's numbers by ad id and date for them.
