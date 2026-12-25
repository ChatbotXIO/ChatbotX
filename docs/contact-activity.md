# Contact activity store and activity-backed contact filters

Channel-agnostic record of what a contact did, used by eleven contact filters:
Last Delivered, Completed WhatsApp Flows, Sent message, Keywords Received,
Executed Flow, Executed Step, Clicked ad, and Email Sent / Delivered / Opened /
Clicked, plus eight conversation-source filters with no tracking date (see "Conversation sources"). Skill: `.agents/skills/contact-filter/`.

## Semantics

- **Since tracking began.** There is no backfill. Negative and "has no value"
  operators mean "no activity since `CONTACT_ACTIVITY_TRACKING_STARTED_AT`".
  Discovery (`contacts.listFilterFields`) reports it per field and the UI shows a hint.
- Set fields: `in` = any of the values; `notIn` = none of them (contacts with no
  history match); `isEmpty` = no activity of that type at all.
- Executed Step is a flow **node** scoped as `flowId:nodeId` (node ids are reused
  when a flow is duplicated).
- Sent message stores only inbound text that matched a keyword rule, normalized
  (accent/case-insensitive) with `normalizeForMatch`.
- Email "No Topic" is the fixed public value `noTopic` (stored as `NO_REFERENCE_ID`).
- Last Delivered: providers with delivery receipts (SDK capability
  `deliveryReceipts`) record from `message:delivered`; others record on a
  successful send.

## Storage

Three tables, no foreign keys, `HASH("workspaceId")` x 64 partitions
(`ContactActivity`, `ContactKeywordMessage`, `ContactState`), plus the small
text dictionary `ContactActivityTextReference` (x 32, see "Conversation
sources"). Every query carries a
parameterized `"workspaceId" =` so the planner prunes to one leaf. Writers insert
with `INSERT ... SELECT` from `Contact ... FOR KEY SHARE` (ordered by id) under
`workspaceRepository.lockWorkspaceForChildWrite`, so nothing is written after a
contact delete or workspace purge. A `CHECK` constraint pins the allowed
(type, reference, parent) pairs; `CONTACT_ACTIVITY_FILTERS`
(`packages/database/src/partials/contact-activity.ts`) is the single registry that
drives storage, writers, filter SQL and discovery. A new activity = one enum value
plus one registry row (and a migration for the `CHECK`).

Writes are idempotent by primary key (`LEAST` for `firstOccurredAt`, monotonic
`GREATEST` for `lastDeliveredAt`, `ON CONFLICT DO NOTHING` for keyword messages).
Producers write before the irreversible side effect and throw so the job retries;
post-SMTP tracking failures go to the `recordEmailTrackingTransition` repair job,
which never re-sends.

## Clicked ad

`clickedAd` ("Clicked ad") is `adClicked` / `ad` activity: the contact came from
that ad at least once. Its producer is `contactReferralEventService.recordAdTouches`
(`packages/business/src/contact-referral-event/`), called from
`contactInboxService.updateTracking` whenever an ad referral arrives. It writes
the per-touch history row (`ContactReferralEvent`, one row per click) and this
activity row in the same transaction, so a retry repeats neither.

- The reference is the ad id, so only an id that is a positive bigint is
  recorded here (Meta and Google ad ids are). Any other id, and a touch that has
  none (a Google click read from Zalo), exists only in `ContactReferralEvent`
  apart from its ad platform (see "Touch writers").
- Values come from `ads.listReferralAds` (scope `ads`), which looks only at the
  workspace's newest 2000 ad touches and reports each ad's ad platform (`provider`,
  also a filter of the operation). An older ad is still a valid value: type or
  paste its id, and its label falls back to the id.
- **Exact `adClick` selector.** Instead of `value`, a `clickedAd` condition (operator `in`, no `value`) can carry `adClick`: `{ network, adKey | null, adKeys?, campaignId?, from, to, channel?, inboxIds? }`. `adKey: null` is the network's "Ad unknown". `adKeys` (optional, 1 to 100, needs a non-null `adKey`) replaces the `adKey` equality with `= ANY(...)` on the same indexed key expression: the row's `clickedAdKeys` of `ads.getAttributedAds`, set only for a TikTok Upgraded Smart+ ad whose stored clicks carry creative ids instead of the canonical `ad_id_v2`. `campaignId` is the campaign the click itself carried (`ContactReferralEvent.campaignId`; `null` = clicks with no campaign, omitted = any campaign); it is checked on the same click, after the clicked-ad index has narrowed the clicks by key and time. `from`/`to` are an instant range of at most 366 days. It matches one click: a contact with at least one click of that network and ad inside the range that also satisfies the channel and inboxes, all on the same click. Old numeric conditions behave as before. It is not available on the flow Condition step. The Ads page's "See contacts who clicked this ad" uses it (an "Ad unknown" row, one per network and campaign, passes its campaign; a known ad's row omits it, because the row's campaign is the network's current one, not the click's); it counts contacts with a click in the range, which can differ from the row's outcome counts, because an outcome's click can be up to 7 days before the range.
- Tracking began later than the store (`FIELD_TRACKING_STARTED_AT.clickedAd` in
  `partials/contact-activity.ts`); there is no backfill from
  `ContactInbox.referral`.

## Conversation sources (inbox filters)

Where a conversation came from: the ad platform of an ad click, the web pages
and campaign parameters a visitor came through, the post a private reply was
sent for, and the origin a contact first came from. They are stored in the same
`ContactActivity` rows as everything above, through the eight contact-filter
fields below. The writers are described under "Touch writers" and the
subsections that follow. The data starts with this release and is not back-filled.

| Field | `activityType` | `referenceType` | Reference id |
|---|---|---|---|
| `clickedAdProvider` | `adClicked` | `adProvider` | fixed: `meta` = 1, `google` = 2 |
| `visitedWebPage` | `webPageVisited` | `webPage` | dictionary id |
| `visitedWebParam` | `webPageVisited` | `webParam` | dictionary id |
| `privateReplyReceived` | `privateReplyReceived` | `channelPost` | `ChannelPost.id` |
| `originatedFromAd` | `originatedFrom` | `ad` | provider ad id |
| `originatedFromAdProvider` | `originatedFrom` | `adProvider` | fixed ids |
| `originatedFromWebPage` | `originatedFrom` | `webPage` | dictionary id |
| `originatedFromWebParam` | `originatedFrom` | `webParam` | dictionary id |

(`clickedAd` is the existing `adClicked` / `ad` pair.) Each new pair is one more
clause of `ContactActivity_allowed_pair_check`, unscoped like the others.

- **Fixed references.** `ContactActivityFilterConfig.fixedReferences` maps each
  public fixed value to its own `(parentReferenceId, referenceId)`; the email
  "No Topic" value is `noTopic` -> `(0, -1)` and the providers are `meta` ->
  `(0, 1)`, `google` -> `(0, 2)`. `0` as a parent and `-1` as a reference are
  reserved, and a stored fixed id is never renumbered or reused. A field whose
  `valueFormat` is `fixed` accepts only those values; a provider is one more line
  of the shared provider table in the registry.
- **Text dictionary.** `ContactActivity.referenceId` is numeric, so a page URL or
  a campaign parameter is stored once in `ContactActivityTextReference`
  (`id`, `workspaceId`, `referenceType` of `webPage` or `webParam`, `value`) and
  the activity row points at its id. It is `HASH("workspaceId")` x 32 partitions,
  not compressed (it is looked up by value and has no time axis), with primary
  key `(workspaceId, id)`, no foreign keys, a unique `(workspaceId, referenceType,
  value)` and indexes for keyset listing and for an anchored-prefix search on the
  value (`text_pattern_ops`). Workspace purge deletes it by primary-key tuple. The
  resolver and the per-workspace cap are described under "Touch writers".
- **Listing.** `conversations.listWebsiteSources` (scope `inbox`) is the value
  source of the four website fields: a read-only page of the dictionary of one
  type, keyset by id, with an anchored-prefix search on the stored value
  (`contactActivityTextReferenceRepository.list`; see
  `docs/inbox-filters.md#listing-the-values-of-the-website-and-ad-filters`). It
  never inserts and never touches the row counter.
- **Readers.** `buildContactActivityExistsSql` (`queries/contact-filter/contact-activity.ts`)
  is the one reader of the store: a contact's activity of one or more fields,
  narrowed to references, as an `EXISTS` expression. Any-of is one `EXISTS` per
  activity type over all the references (a page and a parameter of one source
  filter share it, each reference type keeping its own references); all-of is
  one `EXISTS` per distinct reference; no reference, an empty reference list or
  the read-side kill switch yields `FALSE`. The contact filter calls it
  with the contact id of the contact query, and the inbox list (source filters,
  `docs/inbox-filters.md#source-filters`) with the contact of the conversation,
  always together with `Conversation.sourceId IS NULL`, so only the contact's
  direct chat matches. Each `EXISTS` carries the workspace id as a bound
  parameter (one hash partition) and is served by the primary key (a contact's
  own activity) or, when the planner starts from a rare reference, the reverse
  reference index. A page or parameter given as text is turned into its
  dictionary id by a read-only lookup (`contactActivityTextReferenceRepository.findByValues`);
  a value that is not there matches nothing.
- **`originatedFrom` is the one mutable exception.** Every other activity is
  append-only with the earliest occurrence kept; the origin of a contact can be
  replaced when an earlier message turns up (see "Contact origin"). It deletes
  and rewrites only that contact's `originatedFrom` rows.
- **No tracking date.** The eight fields (`clickedAdProvider`, `visitedWebPage`,
  `visitedWebParam`, `privateReplyReceived`, `originatedFromAd`,
  `originatedFromAdProvider`, `originatedFromWebPage`,
  `originatedFromWebParam`) have data only from this release and are not
  back-filled. They claim no "tracking started" date: `valueSource.trackingStartedAt`
  of `contacts.listFilterFields` is omitted for them (it stays for every other
  field) and the condition dialog shows no "since" note. If there is data the
  filter uses it; a contact with none does not match the positive operators and
  matches the negative ones (`NOT EXISTS`).
- Dictionary ids and post ids are workspace data that never travel with a
  template: the template reference map keeps them verbatim, like ad ids.

### Touch writers: ad platform, web pages and parameters

These record what a contact came through on the message or guest that carried
it. All of them check `CONTACT_ACTIVITY_WRITES_ENABLED` (off: nothing is
recorded) and take the workspace child-write fence, like every activity write.

- **Ad platform** (`adClicked` / `adProvider`). `toAdClickActivityEntries`
  (`contact-referral-event/ad-touch.ts`) adds one record per ad touch to the
  batch `recordAdTouches` already upserts, with the fixed reference of the
  touch's provider from the registry (`meta`, `google`). The ad itself
  (`adClicked` / `ad`) is still recorded only when the touch carries a positive
  numeric ad id; a touch without one, or with a non-numeric one, now records the
  platform only. No extra query: the rows join the existing upsert.
- **Web pages and parameters** (`webPageVisited` / `webPage`, `webParam`). A
  webchat visitor's page URL becomes one page value and up to six parameter
  values, resolved to dictionary ids by `webTouchService` before the
  transaction that records them, which receives ids only.
  - Guest creation (`integrationWebchatService.findOrCreateGuestConversation`)
    resolves its page set before the quota transaction opens and records the rows
    in that transaction.
  - A later message (`createWebchatMessageAction`) compares the canonical set of
    the stored `ContactInbox.webchatParentUrl` with the new URL's. An unchanged
    set (the normal case: same page, a different `#fragment`, a click id) costs
    nothing: no dictionary read, no activity write. A changed set is resolved
    first, then recorded in the `conversationService.recordInboundActivity`
    transaction (`webTouches`). A visitor who returns to an earlier page records
    it again, which is a no-op by the primary key.
  - Best effort, never failing the guest or message. The activity write runs in
    a savepoint inside the caller's transaction, so a failure rolls back only the
    rows and is logged. The dictionary resolution runs before that transaction;
    its failure is caught, logged, and records nothing.
  - No retry. `recordInboundActivity` stores the new `webchatParentUrl` in the
    same transaction, so when a resolve or an activity write failed, the next
    message on that page set counts as unchanged and the visit stays unrecorded
    until the page set changes again.
  - With `CONTACT_ACTIVITY_WRITES_ENABLED` off, the resolution is skipped too: no
    dictionary read and no row is written.
  - The repeat-visitor lookup uses the contact's DM conversation
    (`conversationService.findOrCreate` with `sourceId` null) instead of an
    unconstrained lookup by contact.
- **Canonical values** (`contact-activity/web-source.ts`, the one canonicaliser).
  `webPage`: `http` or `https` only, lower-case (punycode) host, no userinfo,
  fragment, query string or default port, at most 400 bytes; anything else is not
  recorded. `webParam`: `name=value` for `utm_source`, `utm_medium`,
  `utm_campaign`, `utm_content`, `utm_term` and `ref`, the first occurrence of
  each name, a non-empty value without control characters of at most 200 bytes.
  Click ids and every other parameter are dropped.
- **Dictionary resolver** (`contactActivityTextReferenceService.resolve`). One
  indexed read resolves the values that exist. For the missing ones it reads the
  workspace's row count from Redis (`contact-activity:text-reference-count:<workspaceId>`,
  seeded from a bounded `count(*) ... LIMIT cap + 1` with `setNumberIfNotExists`
  and a one-hour TTL that increments never extend, so the count is re-read from
  the table hourly and any drift is corrected). If the count plus the missing values exceeds
  `CONTACT_ACTIVITY_TEXT_REFERENCE_MAX_PER_WORKSPACE` (5000, pages and
  parameters together), the new values are not recorded and no activity is
  written for them; values that already exist keep working, and one warning per
  workspace per hour is logged. Otherwise one autocommit
  `INSERT ... ON CONFLICT (workspaceId, referenceType, value) DO NOTHING
  RETURNING id` creates them, the counter advances by the rows returned
  (`incrementCounter`, which never recreates an expired key: the next call
  reseeds it from the table), and values that returned no row, because a
  concurrent request inserted them first, are re-read.
  - **Approximate by decision.** No lock, no advisory lock, no transaction:
    concurrent requests may cross the cap by a few rows. When Redis fails the
    bounded count query answers for that call, so the cap still holds.
  - **Before and outside the caller's transaction.** The guest-creation quota
    transaction and the conversation row lock never hold an uncommitted entry of
    the dictionary. An orphan row left by a caller that later fails holds a page
    or parameter and no contact data.
  - **Purge fence.** The insert reads the `Workspace` row `FOR KEY SHARE`
    (`purgeStartedAt IS NULL`) in the same statement, so a workspace being purged
    gets no new row and a purge starting meanwhile waits for the statement.
- **Not recorded.** A page that is not `http(s)`, a URL over 400 bytes, a
  parameter outside the allow-list, new values of a workspace at its cap, and the
  pages of any channel other than webchat (no other channel carries a page).
  There is no backfill: a contact's earlier visits are not reconstructed.

### Contact origin (`originatedFrom`)

The origin of a contact is what its **earliest direct message** came through:
the ad platform, the ad, the page and the campaign parameters. It is the only
activity type that is replaced as a set instead of appended to.

- **Where.** `conversationService.recordInboundActivity` (the inbound writers of
  the worker and the webchat action) takes an `origin` input for a
  contact-authored message. Echoes, agent, bot and system messages never pass
  it. `contactOriginService` (`contact-activity/origin.ts`) decides and writes.
- **Only the contact's direct conversation.** The conversation with
  `sourceId IS NULL` (one per contact). A comment conversation, an email thread
  and a review have their own `firstCustomerMessageAt` and never touch the
  origin: an earlier comment does not replace it.
- **The rule**, decided from `Conversation.firstCustomerMessageAt` before the
  statement that moves it, under the conversation row lock:
  - the first contact message ever (no value yet) **sets** the origin;
  - a message strictly earlier than the stored value **replaces** the origin with
    its own touches (an empty set clears it: an earlier message that carried no
    source is the contact's real first message);
  - a message at the same time **merges** (a redelivery, or two messages in the
    same millisecond);
  - a later message writes touches only (`adClicked`, `webPageVisited`), never
    the origin.
- **What a message contributes.** The ad platform and ad come from the ad
  touches the same call already records (`updateTracking` hands the entries of
  `contactReferralEventService.recordAdTouches` back through `onAdActivity`: one
  parse of the referral, no extra query). The page and parameters are the
  message's **full** canonical set, not the change-only set recorded as
  `webPageVisited`: a new webchat guest passes the set guest creation resolved
  in the same request; the first message of a guest created earlier resolves its
  current URL (one indexed read, no write once the values exist) before the
  transaction. The transaction receives ids only.
- **Cost per message.** The caller's `conversation` snapshot decides whether the
  message may be the earliest (`isOriginCandidate`): the stored value only moves
  earlier, so a message later than the snapshot never is. A later message (almost
  all of them) costs nothing: no read, no dictionary lookup, no write. Only a
  message that may be the earliest takes one locked read of the conversation row
  (the row the UPDATE of the same call locks anyway) and one write: an upsert
  for the first message or an equal time, a delete plus upsert for a strictly
  earlier one.
- **Replace.** `contactActivityService.replaceActivityTypeForContact` checks the
  kill switch before it deletes anything, validates the pairs against the
  registry, takes the workspace child-write fence, runs in the caller's
  transaction and deletes only
  `(workspaceId, contactId, activityType = 'originatedFrom')` before it upserts
  the replacement, which may be empty. Every other activity type is refused.
- **Best effort, inside the message's transaction.** The write runs in a
  savepoint: a failure is logged and the message is kept. The kill switch
  `CONTACT_ACTIVITY_WRITES_ENABLED` turns the whole path into a no-op (no
  locked read, no delete, no insert).
- **Imported history and backfill (strict).** The coexist and Zalo history
  imports (`conversationService.bulkAdvanceActivityAndAiContextMarker`) and the
  `firstCustomerMessageAt` backfill (`conversationService.setFirstCustomerMessageIfEarlier`)
  write the marker in bulk. The statement that moves the marker returns the
  contacts whose DM (`sourceId IS NULL`) had a non-NULL marker that moved
  strictly earlier (`originSupersededSql`, one rule), and their origin is
  deleted in the same transaction with one statement per workspace
  (`clearSupersededOrigins` → `clearActivityTypeForContacts` with
  `ignoreWritesSwitch: true`): the recording kill switch does not suppress it
  and a failure is not swallowed, so the marker move and the clear roll back
  together and the job retries both. Imported messages carry no source, so,
  like a live earlier message without touches, they leave the contact without
  an origin. A prior NULL or a later or equal time clears nothing; a comment or
  email conversation never does. This also covers a live message that wrote
  the marker and the origin on a conversation whose true first message is
  older: the backfill lowers the marker and the wrong origin goes with it; a
  conversation whose live marker was already the earliest keeps its origin.
  Until the backfill reaches an old conversation with a NULL marker, its first
  live message still merges its touches into the origin (the state before the
  backfill).
- **Not covered.** An ad touch recorded by a profile lookup without a message
  (Google click read from Zalo) is not an origin. If the touch log of the
  message failed (logged), the ad part of that origin is missing and is not
  retried. There is no backfill of origins.

### Orders from Meta Business Suite (`channelOrderCreated`)

An order a Page creates in its own inbox is stored as `channelOrderCreated` /
`inbox` (reference id = the page's inbox id), written by `receiveMessage` before
the message is saved and by the Messenger history sync, both through
`contactActivityService.record`. The filter has no tracking date. Recognition,
the filter, the history sync and its fallback are in `docs/channel-orders.md`.

### Private reply source (`privateReplyReceived`)

`contactActivityService.recordPrivateReplySource` records
`privateReplyReceived` / `channelPost` for the **internal** `ChannelPost.id` of
the post a comment was made on, once the channel has accepted a private reply
(a DM to the commenter) for it.

- **One hook.** `dispatchWithPrivateReplyMarker` (`apps/worker/src/lib/
  private-reply-marker.ts`) wraps every private-reply dispatch and already knows
  the provider accepted it, so the writer is called there with `source:
  { contactId, channelPostId }`: the inline and deferred text reply, the AI
  reply, the manual composer reply and the first comment-anchored flow message.
  A send that failed with a typed `partial` acceptance (a part of a multi-part
  reply was delivered) records too, because a retry cannot repair it; a `none`
  or `unknown` failure, or a handler that returned `sentCount: 0`, records
  nothing.
  Only the dispatch that carries a `sourceCommentConversationId` records, so the
  later, unanchored messages of a flow add nothing.
- **Best effort.** The writer catches and logs its own failure (`{ err }`); the
  DM has already left and a retry would send it twice. The kill switch
  `CONTACT_ACTIVITY_WRITES_ENABLED` turns it into a no-op.
- **Where the id comes from.** `receiveComment` resolves the `ChannelPost` row
  and copies its id into the stored comment's `contentAttributes.channelPostId`
  and into `IntegrationJobProcessCommentAutomation.channelPostId`. From there it
  travels in the automation context, the deferred private reply job, the AI
  reply job and `CommentAnchor.channelPostId` (also mirrored in the heavy-queue
  schema, which strips unknown keys). A manual private reply reads it from the
  parent comment the worker already loads for the marker. The provider's post id
  is a different value and is never used as a `ChannelPost.id`.
- **Old data.** Every field is optional. A job queued, or a comment stored,
  before the field existed carries no id: the writer logs at info and records
  nothing, so those private replies are not filterable. Nothing is backfilled.
- **Idempotent.** The row is keyed by contact and post; a second private reply
  for the same post, a retried job or a redelivery changes nothing, and an
  earlier time moves `firstOccurredAt` back.
- **Contact level, no DM lookup.** The row does not depend on the contact's DM
  conversation existing: the inline automation path creates that conversation
  only after the send, so requiring it would drop a first-time commenter. The
  reader (a later PR) restricts matches to the DM conversation.

## Kill switches

- `CONTACT_ACTIVITY_WRITES_ENABLED` (default `true`): writers return immediately.
- `CONTACT_ACTIVITY_FILTERS_ENABLED` (default `true`): discovery and the UI hide the
  eleven fields; saved conditions still validate and fail closed (`FALSE`), so an
  audience never widens.

## Counting and broadcast audiences

- `countMode: "exact" | "bounded"` on `contacts.count`, `broadcasts.previewAudience`
  and the private count routes. `exact` (default) runs under a 30s statement
  timeout and answers 503 `countTimeout`; `bounded` stops at `BOUNDED_COUNT_CAP`
  (100,000, never request-controlled) and returns `totalCountCapped`/`countCap`.
- A broadcast audience with a contact filter is scanned once in 5,000-row
  `ContactInbox` pages (`forEachFilteredAudienceChunk`), instead of re-running the
  filter per chunk.

## Operations

- **Apply the migration only with explicit approval.** The
  `AnalyticsEmailTopic.topicId` foreign key is re-added `NOT VALID` to avoid a table
  scan inside the migration transaction. After deploy, run
  `ALTER TABLE "AnalyticsEmailTopic" VALIDATE CONSTRAINT "AnalyticsEmailTopic_topicId_EmailTopic_id_fkey";`
  off-peak, then `packages/database/scripts/backfill-email-topic-reference.mjs`
  (batched, idempotent) to fill `topicReferenceId` for existing rows.
- Deploy order: migrate, deploy writers (worker + builder), then readers.
- Release checklist: set `CONTACT_ACTIVITY_TRACKING_STARTED_AT`
  (`packages/database/src/partials/contact-activity.ts`) to the moment the writers
  go live. Discovery and the filter hint report it as the start of history, so a
  stale date makes "Is Not" / "Has no value" claim coverage that never existed.
  Do the same for `FIELD_TRACKING_STARTED_AT.clickedAd`, which is hard-coded to
  the day its writer was built: set it to the moment `recordAdTouches` ships.
- Widening the `ContactActivity` pair `CHECK` (the table is large and hash-
  partitioned): the enum values are committed by an earlier migration, then one
  later migration drops the constraint and re-adds it under the same name as
  `NOT VALID`, in the same transaction, so there is no window without a check and
  no scan runs under the exclusive lock. It is never validated: it only widens
  the previous constraint, which every existing row already satisfied. New writes
  are always checked; an online `VALIDATE CONSTRAINT` (it takes SHARE UPDATE
  EXCLUSIVE and does not block writes) stays possible.
- Last Delivered is best-effort. A failed receipt batch is logged at error level
  and not redelivered (the message bus acks whole batches); the value only moves
  forward, so the contact's next delivery corrects it.
- Footprint: 3 tables x 64 leaves = 192 leaves, 448 leaf indexes, plus 32 leaves
  for `ContactActivityTextReference`. Watch GIN
  pending-list size on `ContactKeywordMessage_text_trgm_idx`, `ContactState` bloat
  (leaves use fillfactor 80) and workspace purge duration.
- Contact merge does not exist yet; when added it must union activity, move
  keyword messages, take `GREATEST` of state and delete the source in the merge
  transaction.
- Deleted flows, keywords, nodes and topics keep their activity; pickers omit them
  and saved conditions render a "Deleted ... (#id)" label.

## Measured performance

`packages/database/scripts/contact-activity-perf.mjs` (manual, disposable DB only).
One run on a developer laptop, Docker Postgres 18 with default settings, one
workspace of 1,000,000 contacts with 5,000,000 `ContactActivity` rows plus 63
filler workspaces, warm cache:

| Query shape | Time |
|---|---|
| `EXISTS` of one flow over all contacts (100,000 match) | 364 ms |
| `NOT EXISTS` of one flow over all contacts (900,000 match) | 227 ms |
| Capped count (`LIMIT 100001`) of the `EXISTS` | 183 ms |
| Audience-scan page: 5,000 contact ids probed | 22 ms |

The plan prunes to a single leaf partition. Cost is linear in contacts, so a
10M-contact workspace extrapolates to a few seconds for an unbounded whole-workspace
count (hence `countMode: "bounded"` and the 30s exact timeout) and about 45 s for a
full filtered audience scan (2,000 pages). These are a laptop extrapolation, not a
10M staging run; run one before quoting 10M numbers.
