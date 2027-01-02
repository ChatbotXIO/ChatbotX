# Conversions

Conversions is the workspace section where a seller sees, sends and fixes the
sales and leads reported to ad platforms (Meta Conversions API for Messenger,
Instagram and WhatsApp; Google Ads, read-only). It sits at
`/space/{workspaceId}/conversions` and has four pages. Everything a seller can
do there is also a public API procedure (AGENTS.md invariant 23); the API is the
primary surface, the pages are a client of it.

For the engines underneath see `docs/ads-conversion-tracking.md` (Auto send
rules, flow and trigger Meta steps, manual signals, order de-dup ledger) and
`docs/google-ads-conversion-tracking.md`.

## For sellers: the four pages

| Page | Route | What it is for |
|---|---|---|
| Overview | `/conversions` | Status strip (destinations by state), **Needs attention** (only real event loss), **Worth connecting** (destinations with ad customers but no Conversions API; tick several to connect them in one go), results (events by status, purchases, leads, value per currency against the previous period, daily series, breakdown by event and by source). A part that could not be read is left out and reported, never shown as zero. |
| Events | `/conversions/events` | One list of every platform's events, newest first: sent by hand, by Auto send rules, flows, triggers, imports or the API, plus Google Ads conversions and TikTok events. Search by customer name, email, phone or order number; filters for destination, event, source, status, import, rule and range. A row opens a detail with the order lines, the stored error text, the import row, the copies a resend made and the Retry / Send as new actions that are open for it (Retry also for a failed Google Ads conversion, for a workspace super admin only). |
| Destinations | `/conversions/destinations` | Every place conversions go (Pages, Instagram accounts, WhatsApp numbers, Google Ads) with a plain state, the setup step it is stuck on and how to fix it, events sent and failed, Auto send rules and ad customers. Add a destination with the 5-step wizard (Facebook login, or "Advanced": paste a dataset ID and access token); open a destination for its drawer (status, figures, setup steps, Auto send rules) and **Edit connection** for everything about the connection, in one place: dataset, how it is connected and who changed it last, Events Manager, reconnect, another dataset ID or your own dataset and token, Page-wide test mode and, last, Disconnect. Bulk connect: one Facebook confirmation per channel type (Messenger or Instagram, up to 50 at once); WhatsApp is connected one number at a time. |
| Sources | `/conversions/sources` | Where conversions come from: **Auto send rules** (create, edit, enable, delete with a confirm, apply to several destinations, suggestions from the rules your other destinations use, send a test), **Imports** (upload wizard with a preview that sends nothing, a sample row to Meta Test events, history, detail, stop) and the order de-dup setting, plus links to the flow and trigger Meta steps and the contact API. |

The old hidden pages `/dashboard/ads/conversion-events` and
`/ads/conversion-events` redirect to Sources in one hop (all parameters
dropped).

Existing per-channel Conversions API setups carry over unchanged: nobody sets
anything up again. The integration's Ads tab now shows a compact status card
with "Manage in Conversions", and the Facebook login return path goes back to
Conversions.

## Test events and reporting

A test code is not a sandbox switch. We send `test_event_code` at the top
level of the same Meta `/events` request. Meta receives the event for real,
shows it in Test events, and may use it for targeting and ad measurement.
Use codes only for testing and remove them before production sends, as
[Meta's Test Events guidance](https://developers.facebook.com/documentation/ads-commerce/conversions-api/using-the-api#testEvents)
requires.

Page-wide test mode adds the stored `capiTestEventCode` to every send. Its
`testModeOn` reason maps to `setupNotFinished`, with a visible **Turn off test
mode** action. It does not by itself put a destination in **Needs attention**.
Connection and delivery failures still take precedence. The destination SQL
classification mirrors the reason map, so Overview counts, Destinations
filters and setup steps agree.

ChatbotX excludes history rows marked `isTest` from its Overview totals,
Events summary statistics, daily rollups, and production last-sent facts.
Those rows remain visible in event history with a test notice. One-off test
sends do not write event history. These are ChatbotX reporting choices, not
claims about Meta's measurement.

A customer selected for **Send test** is sent to Meta for real, including
sample event values where the test uses them. The pre-send warning explains
that this may affect ad measurement; it does not promise that the customer
is unaffected. Use the preview or `dryRun` to check without sending anything.

## Permissions

| Permission | Gives |
|---|---|
| `analytics` or `conversions` (or `superAdmin`) | Read: every Conversions page and every private read. `hasConversionsReadAccess` in `packages/business/src/workspace-member/permissions.ts`; the layout 404s without it. |
| `conversions` | Write: send an event, retry / resend, test sends, imports, Auto send rules, settings. |
| `triggers`, `webhooks` | Separate keys for the Triggers and Webhooks pages (they used to be `superAdmin`-only). Defaults to off for stored members; `superAdmin` passes. A member with one does not get the other. |
| `superAdmin` | Connect and disconnect a destination, paste a dataset and token, set or clear a Page-wide test code. |

Contact reach still applies. An event that names a contact needs that contact
inside the member's scope; a member limited to assigned contacts cannot send
contact-less (in-store) events, must name the customer in a test send, and is
refused imports, which match every contact of the workspace. A sale that names
an order number needs `ecommerce`. A trial-expired workspace is read, delete and
cleanup only (invariant 14): deleting a rule and stopping an import stay allowed.
See `docs/developer/workspace-permission-guards.md`.

The public API uses workspace tokens with scope `ads` (see
`docs/developer/workspace-api-tokens.md`); a `read_only` token reads, a `full`
token writes. Tokens and MCP OAuth are workspace-level: they carry no member, so
the member rules above (permission keys, contact scope, `ecommerce` for an order
number) do not apply to them. A mobile member session reaches none of these routes:
none is in `MOBILE_MEMBER_ROUTES` and no member scope grants `ads` (403, pinned in
`apps/builder/__tests__/conversions-public-api.test.ts`). The member rules are
enforced by the browser actions and private reads only.

## Data model and storage

Built for billions of rows; every table is workspace-scoped and purged through
the workspace purge (`docs/agents/invariants.md` 24).

```
send paths ─► MetaCapiEvent / AdsConversionEvent      working tables (outbox), small
                 │ one terminal-transition service per store, same transaction
                 └──────────────► ConversionEvent           raw history (TimescaleDB hypertable)
                                    + ConversionStatDirty   "this workspace-day changed"
conversionStatsRollup job ─► ConversionDailyStat            daily totals in the workspace time zone
```

- **Working tables** (`MetaCapiEvent`, `AdsConversionEvent`) are the send queue
  and the idempotency window. Terminal rows are deleted `maxEventAgeDays + 1`
  days after they ended: 8 days, or 63 for an in-store sale (Meta accepts an
  event for 7 days, 62 for a physical-store sale).
- **`ConversionEvent`** is the history: a hypertable on `occurredAt` (30-day
  chunks, primary key `(occurredAt, id)`, ids are the Conversions ids `mc_…`,
  `ac_…`), compressed after 70 days, **raw history kept 13 months** (whole
  chunks dropped). Only the workspace is a foreign key; links resolve at read
  time. It holds no hashed identifiers, tokens or raw provider payloads.
- **`ConversionDailyStat`** is an ordinary table: one row per
  `(workspace, period, localDate, destinationKey, platform, event, source, status,
  currency, ruleId)` with `count` and `valueSum`. `ruleId` is `0` for events no
  rule made (the same sentinel pattern as an empty `currency`), so a rule's
  30-day sent / skipped / failed come from stats. `localDate` is computed in the
  workspace time zone, so every zone (including +5:45 and DST) is exact. Days
  older than 13 months are folded into monthly rows (`period = 'month'`, first
  day of the month); rows older than 10 years are deleted. Changing the
  workspace time zone re-marks the last 13 months dirty; older days keep the
  zone they were computed in. Overview totals trail by at most one rollup
  interval, and today's part is a live count of the history plus in-flight
  rows.
- **`ContactConversion`**: a lifetime per-contact summary of Auto send events,
  written in the same transaction as each `AdsConversionEvent`. The contact
  filter, retarget segments and the Facebook audience read it so they never
  miss a contact after the 13-month cut-off.
- **`ConversionIdempotencyKey`** `(workspaceId, channel, sourceKey)`: the replay
  ledger of keys a caller can repeat (manual `idempotencyKey`, offline
  `eventId` or derived keys, import rows, resend with a key). Kept 92 days after
  receipt (the widest event age, 62 days, plus 30); not gated by the history
  parity. The working tables are pruned sooner (8 / 63 days), but a replay stays
  `replayed` / `idempotencyConflict` while its key exists; after 92 days the key
  is pruned and a repeat may be sent as a new event.
- **`ConversionOrderOccurrence`**: the "one event per order" ledger, see
  `docs/ads-conversion-tracking.md`.
- **`ConversionStatDirty` / `ConversionStatClaim`**: markers for the rollup;
  `ConversionStatDirty` stays near empty.

### Scheduled jobs (`pnpm --filter worker worker:schedule` must be running)

| Job | Cadence | What it does |
|---|---|---|
| `conversionStatsRollup` | every 5 min | Claims dirty workspace-days and recomputes each fully from `ConversionEvent` (recompute, not increment, so retries are exact). |
| `conversionHousekeeping` | daily 04:20 | Folds stat days older than 13 months into months; deletes stats older than 10 years. |
| `conversionHistoryBackfill` | every 10 min until done | Copies existing terminal working rows into `ConversionEvent` in keyset batches; `doneAt` is set only after the final pass is empty **and** `BACKFILL_GRACE_MS` (24 hours) has passed. |
| `adsConversionPendingRedrive` | every minute | Re-queues a pending Auto send row whose queueing was lost, settles a stale lease, and expires a pending row older than the event window as failed. |
| `metaCapiHousekeeping` | every 10 min | Also re-queues stalled conversion imports, and prunes the working tables and the replay keys (see the gates below). Its handler is `conversionsMaintenance` in `apps/worker/src/schedule/handlers/conversions.ts`. |

Without `worker:schedule`, Events shows nothing for old rows and Overview
trails.

### Prune gates and `CONVERSION_READER_PARITY`

The working-table prune deletes rows the old readers still use, so it runs only
when **both** hold, per store: the store's history backfill has `doneAt`, and
`CONVERSION_READER_PARITY=confirmed`.

- `verify` (default): the Auto send funnel and delivery summary read from the
  history, and a sampled share of requests also runs the old working-table read
  in the background and logs a warning with counts when they differ. The prune
  stays off.
- `confirmed`: set by an operator once the production mismatch logs have stayed
  clean. The comparison stops and the prune may run.

Ranges older than 13 months: the public API answers 400 `rangeTooOld`; the
private dashboards and CSV clamp to the raw history start.

## De-duplication and idempotency

| Layer | Rule |
|---|---|
| Auto send rules | `sourceEventId` is deterministic. Tag, keyword, reply and template rules have a `frequency`: `oncePerDay` (default; one per contact-inbox per UTC day of the occurrence's own time) or `everyOccurrence` (keyed on the persisted occurrence id). Order and contact-info rules have their own once-only identity and reject `frequency` (`frequencyNotSupported`). |
| Flow and trigger Meta steps | Optional `frequency`: `everyRun` or `oncePerDay`. Absent keeps main's default (`oncePerDay` only for WhatsApp `business_messaging`, else `everyRun`). `everyRun` keys include the flow execution key plus visit count, or the trigger occurrence key, so a retried job collapses into the event it already stored. |
| One event per order | `Workspace.orderEventDedup`: `oncePerOrder` (default) or `perSource`. Read and change it with `conversionSettings.get` / `conversionSettings.update`. A second send of the same order event to a destination answers `alreadySent` (offline), `orderEventAlreadySent` (409, contact send) or `duplicate` (import). A failed, skipped or test holder is replaced by the next send; a holder that reached Meta, may have (`outcomeUnknown`), or is still pending keeps the key. A retry never changes the ledger. A resend is an explicit extra send: when the original held the key and provably never reached Meta (failed, skipped) the key moves to the copy; when it reached Meta or may have (sent, `outcomeUnknown`) the key stays on the original and the copy carries none, so a failed copy never lowers the protection of an order already counted. Retry and resend lock the original's row (after the destination lock and the ledger row), re-check it there, and serialize; two identical resend requests (same `idempotencyKey`) return the first copy with `duplicate: true`. When no one held the key, the copy reserves it; if a concurrent send took it first the resend is rolled back (nothing is queued) and refused with `orderEventSentAgain` naming the holder. A copy whose origin kept the key (the holder is its `resendOfEventId`, or an event further up the lineage when it is a copy of a copy) is an extra send that needs none: it can be retried or resent, and the ledger is left untouched. The direct parent is compared without a read; a copy of a copy reads the lineage once (one recursive query on the working table, workspace-scoped, at most 10 hops), and an event that is no copy reads nothing. The same check backs the retry and resend clicks and the button state, so they agree. |
| Offline send / import | A repeated `eventId`, `orderNumber` or `externalOrderId` is `replayed`, never sent twice, for 92 days after it was first received. The same `eventId` with different content is `idempotencyConflict`. With none of them `deduplicated` is false and a retry may create another conversion. Offline and import share the key `ext:{pageId\|igId\|wabaId}:{eventId}`; WhatsApp is scoped by WABA. |
| `Idempotency-Key` header | Generic replay stored 24 hours (`IDEMPOTENCY_RETENTION_HOURS`), scoped to the credential. For `conversionEvents.resend` and `metaCapiEvents.create` the header is also turned into a durable event key, so a retry after the in-flight claim (5 minutes) or a Redis outage still finds the first event. A dry run and a test send reserve nothing: send them without the header (`dryRunNotIdempotent`, `testNotIdempotent`). The custom-connection route is exempt (it carries a credential). |
| Delivery | A send takes a lease; a connect-phase failure releases it for retry; a failure after the request was sent is `capi:outcomeUnknown`, never resent automatically (only an explicit resend). |

## Public API

All routes are under `/v1`, scope `ads`. Operation keys are the router key plus
the procedure; they become the MCP tool name (snake case) and the CLI derives its
command from the path (`apps/cli/README.md`, section `conversions`). Code lives
in `apps/builder/src/features/conversions/api/{public,public-imports}.ts`,
`features/ads/api/public.ts`, `features/meta-conversions/api/public.ts` and
`features/channel-integrations/api/public.ts`; error sets in
`features/conversions/lib/error-sets.ts`.

### Reads and settings

| Operation | Route | Notes |
|---|---|---|
| `conversions.getOverview` | `GET /conversions/overview` | `from`, `to` (default last 30 days, 13 months back at most), `platform` (`meta`, `google`, `tiktok`), `destinationKeys[]` (at most 50), `event`, `source`. Errors: `invalidRange`, `rangeTooOld`, `destinationNotFound`. A part that failed is reported in `sources` with `status: error` (parts: `history`, `inFlight`, `googleAds`, `tiktok`, `destinations`). |
| `conversionSettings.get` / `.update` | `GET` / `PATCH /conversions/settings` | `orderEventDedup`. Events sent before the change are not re-examined. |
| `conversionDestinations.list` | `GET /conversion-destinations` | Filters `classification`, `platform`, `channel`, `hasAdCustomers`, `connected=true` (only connected, supported Meta destinations), `search`, `sort` (`adCustomers`), keyset `cursor`, `limit` (default 30, max 50). `connected=false` is invalid. Needs-attention first. Each item carries `destinationKey` and the channel integration `id`. Errors: `invalidCursor`, `cursorFilterMismatch`. |
| `conversionDestinations.get` | `GET /conversion-destinations/{destinationKey}` | Setup steps, counts, rules, `details` (dataset id, connection method, settings time, last editor, test mode). 404 `destinationNotFound` for a destination that no longer exists, such as `meta:{channel}:integration:{id}`; its events are still listed. |
| `conversionEvents.list` | `GET /conversion-events` | Filters `platform`, `destinationKey`, `destinationKeys[]` (at most 50), `event` (`custom` lists every free-named event), `source`, `status`, `importId`, `ruleId`, `search`, `from`, `to`, `limit` (default 30, max 100), `cursor`. Errors: `invalidRange`, `rangeTooOld`, `invalidCursor`, `cursorFilterMismatch` (422: same filters), `searchTooShort` (3 characters; a whole order number may be shorter), `searchTooBroad` (more than 200 matching contacts), `destinationNotFound`. Items carry no email or phone. TikTok events: see below. |
| `conversionEvents.get` | `GET /conversion-events/{id}` | Ids start `mc_` (Meta), `ac_` (Auto send), `ga_` (Google Ads) or `tt_` (TikTok). Detail adds `products`, `errorCode` (the stable failure code, same as `failure.code`; never the provider's error text), `importRow`, `createdAt`, `conversationId`, `resentAs` and `actions` (retry and resend open now, with the `reason` when not). Errors: `invalidEventId` (a malformed id, or one outside the Postgres bigint range: checked once with `isBigintId`, so it never reaches the database), `eventNotFound`. `actions.*.reason` is `contactNotAccessible` in the builder when the member's contact scope does not include the event's customer. |

### Sending and fixing events

| Operation | Route | Notes |
|---|---|---|
| `conversionEvents.send` | `POST /conversion-events` | Up to 100 events per call (`MAX_OFFLINE_EVENTS_PER_CALL`): `event` (`purchase`, `lead`, `orderCreated`, `orderShipped`, `orderDelivered`, `orderCanceled`, `orderReturned`, `custom` + `customName`), a `customer` (plain email and/or phone, or an existing `contact`), and either `orderNumber` or `value` / `currency` / `products`. `occurredAt` defaults to now (or the order's time for an `orderNumber`) and reaches back 62 days for an in-store sale, 7 for a chat customer (`eventTooOld`, `eventInFuture`). One result per event (`created`, `replayed`, `rejected`, `alreadySent`): a bad event never fails the others. `dryRun` and `testEventCode` (Meta with a test code (also shown in Test events; Meta may use it for ad measurement), at most 10 events, `testBatchTooLarge`) reserve nothing. Whole-request errors: `destinationRequired`, `destinationNotFound`, `destinationNotConnected`, `testBatchTooLarge`, `testEventFailed`, `dryRunNotIdempotent`, `testNotIdempotent`, plus the shared idempotency errors. `confirm_outbound`. |
| `conversionEvents.retry` | `POST /conversion-events/{id}/retry` | Retries a failed Meta event once within its window, or a failed Google Ads conversion (`ga_…`) once as a new attempt (`googleAdsConversionService.retry`; `notFailed` / `alreadyRetrying` / `notFound` otherwise). In the builder a Google retry needs a workspace super admin and is refused for a support session (`superAdminOnly`, also in `actions.retry`), the same rule as Settings → Integrations → Google Ads; through the API the `conversions` scope suffices. Auto send (`ac_`) and TikTok (`tt_`) events are not retried. Anything else is 409 `notRetryable` with `data.reason`; `orderEventSentAgain` (a newer event replaced it) shares the code. `resentAsCopy`: an event that was already resent as a copy cannot be retried (the message names the newest copy, `mc_<id>`; this is checked before `orderEventSentAgain`, so an original whose key moved to its copy reports `resentAsCopy`, never a newer event); it is checked under the original's row lock, the one a resend holds while it makes its copy, so a concurrent resend and retry never both send. The event detail reports it in `actions.retry` and the drawer hides Retry and points to the copy (`resentAs`). `confirm_outbound`. |
| `conversionEvents.resend` | `POST /conversion-events/{id}/resend` | Sends a copy of a finished Meta event as a new one (`idempotencyKey` or header; a repeated key returns the first copy with `duplicate: true`). Same `notRetryable` family; a test event, or a send made while the destination's Page-wide test mode was on (its history row has `isTest`: ChatbotX excludes it from its own statistics; Meta may use it for ad measurement), is `testEvent`, and the event detail's `actions.resend` says the same. `destinationNotConnected` and `notFound` also carry `data.reason`, like `notRetryable`, on both routes. |
| `metaCapiEvents.create` | `POST /contacts/{identifier}/meta-capi-events` | The contact's own conversation. `eventName` or `event` (exactly one: `eventSelectionInvalid`), `orderNumber`, `value`, `currency`, `occurredAt` (never in the future, at most 7 days back), `dryRun`, `testEventCode`, `idempotencyKey`. Delivery is synchronous (waits up to about 10 seconds). `confirm_outbound` (new in Conversions: it was unconfirmed before). Errors include `eventTooOld`, `eventInFuture`, `testEventCodeInvalid`, `testEventFailed`, `testNotIdempotent`, `dryRunNotIdempotent`, `contactNoConversation`, `contactNotFound`, `destinationNotConnected`, `orderEventAlreadySent` (409). |
| `metaCapiEvents.get` | `GET /meta-capi-events/{id}` | Stored outcome. |

**Test customer eligibility.** A test is addressed to the customer's chat id, so
the customer must be one Meta can match: a Messenger or Instagram chat id must be
a numeric page-scoped / IG-scoped user id (one rule per channel in
`channel-policy.ts`, `isMessagingIdUsable`), and a WhatsApp customer needs a
click-to-WhatsApp ad click. A contact created by an Inbound Webhook or an import
has a source id that is not a page-scoped id: the test is refused with
`contactNoConversation` (and `invalidMessagingId` for an explicit non-numeric
`messagingId`, shown as the same refusal in the builder) before any request to
Meta. The wizard's picker is the generic contact search, so it still lists such
a contact; picking it and pressing Send shows the refusal and keeps Send off
until another customer is chosen. If Meta itself refuses the customer's id
(subcode 2804019) the answer is the same `contactNoConversation`, never the raw
Meta text; every other Meta rejection stays `testEventFailed`. A valid
`messagingId` from an existing caller is unchanged.

**TikTok events in Events and Overview.** The events sent to TikTok's Events
API (`TiktokConversionEvent`: paid orders and the flow step "Send TikTok event")
are read as a fourth store, `tt_<id>`, in the same `(occurredAt, id)` order as
the other three, so paging stays exact. `platform: tiktok`, destination kind
`tiktokPixel` named by the pixel code (key `tiktok:{pixelCode}`), event
`tiktokEvent` with TikTok's name (`Purchase`, `Lead`, …) as `eventName`,
`channel: tiktok`. The time is the row's `createdAt` (when it was recorded and
sent). Source: an order (`order-purchase-…` event id) is `manual`, a flow step
(`contact-event-…`) is `flow`. Statuses map `pending → queued`, `sent`,
`failed`, `skipped` (only when the connection was gone: `notConnected`);
TikTok's error text is never returned. A TikTok event is read-only (no retry or
resend); a `pending` one whose send job was lost is queued again by
`sweepStrandedTiktokEvents` in the 10-minute maintenance run, and ends `failed`
(`expired`) after TikTok's 7-day event window (see
`docs/ads-conversion-tracking.md`, "Stranded sends"). It has no destination of `conversionDestinations.list`, no normalized
event, no import and no Auto send rule, so a filter on any of those leaves
TikTok out. Overview counts TikTok per local day and status, with no event or
value breakdown, like Google. The `conversionPlatform` database enum is
unchanged: the read-side list is `conversionEventPlatforms`.

**Rate limit.** `conversionEvents.send`, `conversionEvents.retry`,
`conversionEvents.resend`, `conversionEvents.testImportRow`, `ads.testRule`,
`{channel}Channels.sendCapiTestEvent`, and the dry runs and test sends of
`metaCapiEvents.create` share one bucket (the matching builder actions spend the
same one): 5 calls per 10 seconds per workspace (`429`, `Retry-After`). To send many past events use
an import instead of looping.

### Imports

The same flow as `/v1/products/imports*`, plus cancel.

| Operation | Route | Notes |
|---|---|---|
| `conversionEvents.getImportTemplate` | `GET /conversion-events/import-template` | XLSX as base64, headers in `language`; includes the optional store order number column. |
| `conversionEvents.createImportUpload` | `POST /conversion-events/imports/upload-url` | CSV up to 100,000 rows / 20 MB, XLSX up to 20,000 rows / 10 MB (`importFileTooLarge` at upload when the file is over the size limit; `importTooManyRows` when the headers are read, the import starts (an XLSX is refused before anything runs) or a row is tested and the file has more rows than that). A CSV cannot be counted without reading it: the run processes every row up to the cap (for a real import they are stored and sent), then ends `failed` with `failureCode` `importTooManyRows` (`errorMessage` names the limit); nothing past the cap is read, stored or sent, and the import detail shows the counts of the rows handled. |
| `conversionEvents.peekImportHeaders` | `GET /conversion-events/imports/files/{fileId}/headers` | Headers and `suggestedColumnMap`. |
| `conversionEvents.startImport` | `POST /conversion-events/imports` | `fileId`, `destinationKey`, `columnMap`, `event`, `currency`, `timezone`, `allowDuplicates`, `dryRun`. A row with an order number column resolves the order (`orderNotFound` when unknown). `dryRun` counts and sends nothing. The file's headers are always read: a `columnMap` that names a column the file does not have is 422 `conversionImportColumnMapInvalid` and the message names the missing columns. One real import per destination (409 `conversionImportAlreadyRunning`); at most 3 active imports per workspace, previews included (429 `conversionImportLimitReached`). `confirm_outbound`. |
| `conversionEvents.testImportRow` | `POST /conversion-events/imports/test-row` | One row to Meta Test events with `testEventCode` (never stored). `rowNumber` is optional (2 to 21: the header is row 1, so only the first 20 data rows can be tested); default is the first of them the import would accept. Duplicates (events already sent, rows repeated in the file) are not checked, so a row that passes can still be `duplicate` in the import. Nothing is stored or counted in ChatbotX. Meta may use the event for ad measurement. Errors: `conversionImportSampleRowRefused` (`data.reason`, `data.rowCode`), `conversionImportSampleRowNotFound` (a `rowNumber` past the end), `conversionImportFileHasNoRows`, `testEventCodeInvalid`, `testEventFailed`. `confirm_outbound`. |
| `conversionEvents.listImports` / `.getImport` | `GET /conversion-events/imports[/{id}]` | `countsByReason`, `errorSample` (at most 50 rows; each row error has a stable `code` such as `rowNoCustomer` or `eventTooOld`), `startedBy` (member, or api). Failed rows are not a server file: the browser offers the sample as a CSV. |
| `conversionEvents.cancelImport` | `POST /conversion-events/imports/{id}/cancel` | A running import ends between batches and keeps what it stored. Allowed on an expired trial. 409 `conversionImportNotCancellable` once finished. |

Import errors at start: `conversionImportFileNotFound`,
`conversionImportFileTypeInvalid`, `conversionImportTimezoneInvalid`,
`conversionImportColumnMapInvalid`, `conversionImportLimitReached`,
`conversionImportAlreadyRunning`, plus `destinationRequired`,
`destinationNotFound`, `destinationNotConnected`.

### Auto send rules (`ads` router)

`ads.listRules`, `ads.getRule`, `ads.createRule`, `ads.updateRule` (PATCH; also
toggles with only `enabled`; `expectedUpdatedAt` guards a concurrent edit with
409 `ruleVersionConflict`; the deprecated `PUT` and `/status` routes are hidden),
`ads.deleteRule`, plus:

- `ads.suggestRules` `GET /ads/conversion-rules/suggestions` (up to 10 rules
  your other destinations use, most used first; creates nothing).
- `ads.listRuleStats` `GET /ads/conversion-rules/stats` (per rule: 30-day
  sent / skipped / failed, `mainSkipReason`, last sent, last editor; test sends
  not counted in ChatbotX).
- `ads.batchCreateRules` `POST /ads/conversion-rules/batch` (up to 50
  `destinationKeys`; per-destination `created`, `alreadyExists`, `rejected`;
  `dryRun` answers `wouldCreate`; safe to repeat).
- `ads.testRule` `POST /ads/conversion-rules/{id}/test` (Meta with a test code (also shown in Test events; Meta may use it for ad measurement),
  `testEventCode` never stored; the contact must have a conversation with the
  rule's destination). `contact` is required; refusals are `contactNotFound`
  (404: missing or outside the caller's scope) and `contactNoConversation`
  (422). `confirm_outbound`.

A rule has `eventType` (`lead`, `purchase`, `orderCreated`, `orderShipped`,
`orderDelivered`, `orderCanceled`, `orderReturned`), a `trigger` (`templateSent`,
`tagApplied`, `keywordMatched`, `contactReplied`, `orderStatus`,
`contactInfoProvided`), `destinationKey`, `frequency` and an audit of who last
changed it (`updatedVia` member or api; `—` for a legacy rule or deleted member).

An `orderStatus` trigger takes `statuses` and an optional `sources` (`webshop`,
`api`, `manual` for Inbox orders, `shopify`, `woocommerce`): the rule sends only
for orders from those sources, and for every source when it is omitted or empty.
The dialog shows it as "Order source", next to the order states.

Rule value storage follows the source: `fixed` requires both `value` and an ISO
4217 `currency`; `none` stores neither; `orderTotal` also stores neither because
the evaluator sends the matched order's `total` and non-null `currency`. Changing
a rule away from `fixed` clears both stored fields.
Create / update replies carry `duplicateWarnings`.

### Channel Conversions API routes (`{channel}Channels`)

Scope `channels`, except `connectCustomCapi`, which needs scope `ads`.

`PUT .../{id}/capi/dataset`, `DELETE .../{id}/capi`, `PUT .../{id}/capi/test-event-code`
(the Page-wide code; deprecated in favour of the per-request code), `POST .../{id}/capi/test-event` (per-request
`testEventCode`, `contact` or `messagingId` (one of the two is required: the seller always
chooses the customer, there is no automatic pick; with neither it is `sampleCustomerRequired` and nothing is sent), returns `contactId`; errors `sampleCustomerRequired`,
`contactNotFound`, `contactNoConversation`, `testEventCodeInvalid`,
`channelUnsupported`) and `PUT .../{id}/capi/custom-connection`
(`connectCustomCapi`, `confirm_destructive`): pastes a dataset ID and access
token; needs a full token with scope `ads`; 5 attempts a minute per workspace
(shared with the browser); Meta refusing the pair is `invalidToken`; nothing is
stored on failure; the token is stored encrypted and never returned, logged or
audited; Instagram Business Login is `channelUnsupported`. The Facebook login
connect has no token equivalent (a browser OAuth step).

### MCP

Every outward-sending operation above is gated: `conversionEvents.send`,
`.retry`, `.resend`, `.startImport`, `.testImportRow`, `metaCapiEvents.create`,
`{whatsapp,messenger,instagram}Channels.sendCapiTestEvent` and `ads.testRule` are `confirm_outbound`; `connectCustomCapi` is
`confirm_destructive`. None of the Conversions operations is a default-visibility
tool, so they are reachable through `search_tools` / `call_tool`. The outbound
list is pinned in `apps/builder/__tests__/public-spec-mcp.test.ts`.

## Known limits

- **Duplicated next-node continuation under `everyRun`** (all flow step types):
  when a parent job stalls after enqueueing its next-node continuation and runs
  again, a second continuation with a new job id is a new execution key, so an
  `everyRun` Meta step can send twice. Use `oncePerDay` or an order-based send
  where a duplicate matters.
- **Template-sent occurrence:** a delivered template cannot share a transaction
  with its occurrence row; it is stored right after acceptance with 3 retries and
  never throws (throwing would resend the template). It is lost only if the
  database is down for all 3 retries (logged).
- An Auto send rule does not re-attempt its own failed occurrence (the
  `sourceEventId` is deterministic); other paths take the key over.
- Imports carry no ChatbotX order unless the row names the order number, so a
  free-text order id is not ledgered.
- A contact-info rule sends again if the phone or email is cleared and entered
  again after its working row was pruned (8 days): the first occurrence is derived
  from the empty-to-set change and no ledger outlives the working row, by design.
- The events `source` filter has no `api` value: a send made through the public
  API is stored as `manual` or `offline` (the Events list labels it "API"), and
  the daily stats cannot tell it apart from a member's send.
- `ads.suggestRules` never suggests `templateSent` rules (a template belongs to
  one integration).
- Contact merge does not re-key `ContactConversion`.
- Stats older than 13 months are monthly, in the time zone they were computed in.
- A Meta CAPI send made before the deploy that carried a Page-wide test code is
  rebuilt by the history backfill as a production row (`MetaCapiEvent` stores no
  carried-test-code flag), so it counts as a production send for last-sent /
  `ready` (within 30 days) and in Overview stats.

## Deploy notes

### Inbox Purchase moves to Auto send rules

Meta hears of an order only through Auto send rules. The built-in Inbox Purchase
sender, the **Report orders to ads** page and `GET/PATCH /v1/ecommerce/ad-signals`
(with its CLI commands and MCP tools) are removed: a **breaking change** for API
clients. Replacements: the conversion rule operations, `googleAds.updateOrderSettings`
and `tiktokEvents.update`. In the app, the Google Ads and TikTok order switches are
on the Google Ads page and Settings → Integrations → TikTok Events.

The migration `20261230074059_inbox_purchase_rules` creates the rules in one
statement. A workspace gets them when it is not being purged, had the Meta switch
on (the default) and has at least one Inbox order. On each connected Meta
destination it adds "order accepted → Purchase", value = order total, for Inbox
orders (`sources: ["manual"]`), sending for every customer (`adAttributed` on
WhatsApp, which takes ad customers only). A destination with an enabled rule that
already sends this is skipped. Other workspaces, and destinations connected
later, get no rule: add one in Conversions.

**Deploy**

1. No process may run with `SNOWFLAKE_PLACE_ID=0`: the migrated rules use place
   id 0.
2. Apply the migrations (`20261230074058_ads_rule_audience`, then
   `20261230074059_inbox_purchase_rules`; never automatically) **immediately
   before** rolling out the builder, then the worker, and finish promptly.
3. Accepted while old pods are still running: an old pod runs the old sender and
   reads the migrated rule as an ad-only rule for every source, so an order
   accepted then may send two Purchases; an organic Inbox order accepted on an old
   pod may send none; saving a migrated rule through an old builder drops its
   `sources` (it then shows "All sources"); a change of the old Meta switch is
   ignored.
4. Nothing is sent for orders already accepted when the migration ran.

**Rollback.** Fix forward is the supported path. If older code must be deployed,
first disable the migrated rules. They are found by their ids (place id 0, the
migration's millisecond), not by fields a member can edit. Keep the returned ids:

<!-- inbox-purchase-rollback -->
```sql
UPDATE "AdsConversionRule" r
SET "enabled" = false, "updatedAt" = now()
FROM drizzle.__drizzle_migrations m
WHERE m."name" = '20261230074059_inbox_purchase_rules'
  AND r."id" >= (floor(extract(epoch FROM m."applied_at") * 1000)::bigint - 1075593600000) * 16384
  AND r."id" < (floor(extract(epoch FROM m."applied_at") * 1000)::bigint - 1075593600000 + 1000) * 16384
  AND (r."id" / 1024) % 16 = 0
RETURNING r."id";
```

Known and accepted: an order whose rule Purchase was already sent or is pending
can get a second Purchase from the old sender, and `everyone` rules made after
the deploy run as ad-only rules on old code.

**Rolling forward again** does not re-run the migration (it is recorded by name).
Re-enable the same rules, using the ids the rollback returned:

```sql
UPDATE "AdsConversionRule" SET "enabled" = true, "updatedAt" = now()
WHERE "id" IN (/* ids returned by the rollback */);
```

### Other notes

- The Inbox "Send Dataset CAPI signal" popover now needs the `conversions`
  permission (a super admin passes), like every other conversions send. Members
  who sent from the Inbox before must have `conversions` turned on; without it
  the popover explains why and offers no Send. `signalState` returns `canSend`.
- Deploy the builder and the worker together: the backfill grace
  (`BACKFILL_GRACE_MS`, 24 hours) assumes both write history, and flow, trigger
  and rule events for a disconnected destination are refused at create time.
  Within that, order the rollout: migrations, then the builder (every old pod
  gone), then the worker. Migration `050120` adds the `sending` value to
  `adsConversionCapiStatus`, and only the new worker writes it (it marks an Ads
  event while its send is in flight). The previous builder does not know the
  value: its public event output schema is a closed enum
  (`capiStatus: adsConversionCapiStatusSchema`), so `ads.getEvent` and the event
  list fail output validation (an error response) while a `sending` row is in
  the result, and its delivery summary maps the status through a table with no
  `sending` entry, so it silently miscounts (the row is missing from every
  bucket) instead of failing. A new worker started before the last old builder
  pod is replaced therefore opens a short window of errors on those reads;
  builder first leaves none. A rollback of the builder after the worker has run
  has the same problem until the worker is rolled back too (the enum value stays
  in the database; old code simply never writes it).
- Behaviour change for existing workspaces (put it in the release notes): the
  migration gives every workspace `orderEventDedup = oncePerOrder`, so after
  deploy a second send of the same order event to the same destination from
  another source (for example a flow step and a trigger action) is refused or
  skipped. A workspace that wants every source to send switches to `perSource`
  with `PATCH /conversions/settings` (CLI `conversions:settings:update`).
- `worker:schedule` must be running (the jobs above).
- Apply the migrations `20261203050120` through `20261203050134` (the
  TimescaleDB statements are part of `050120`); never auto-apply. A development
  or staging database that already applied an earlier version of this series (one
  with other folders or statements than the current ones) must reset the
  `050120`-`050134` series first: its statements have no `IF NOT EXISTS`, so
  re-running them on such a database fails. After deploy
  keep `CONVERSION_READER_PARITY` at `verify`, watch the mismatch warnings, and
  only then set `confirmed` to let the prune run.
- A repeated `Idempotency-Key` replays the first answer for 24 hours, except on
  a dry run or test send (refused with `dryRunNotIdempotent` /
  `testNotIdempotent`) and on the custom-connection route.
