# Reviews

Facebook Page recommendations ("reviews") and the comments under them are inbox conversations: a review thread is a comment thread whose anchor is a review instead of a post. This page documents the public API, the worker guard and the operations runbook (the `ratings` webhook, the ingestion switch, rollout and rollback).

## Model

- `Review` (`packages/database/src/schema/review.ts`) is the anchor: one row per (inbox, provider review key). Its conversations are `Conversation.sourceId = 'review:<Review.id>'`, one per person (the reviewer and each commenter). Derive the kind with `conversationKindOfSource`, never from `sourceId` by hand (invariant 28).
- Review ingestion is off by default (`REVIEW_INGESTION_ENABLED`, `REVIEW_INGESTION_WORKSPACE_IDS`). With it off the API works and lists nothing.
- A review first seen through a comment shows `detailsReceived: false`; one first seen through an edit has its details but no review message (`reviews.reply` answers 409 `rootNotFound`).

## Public API (scope `inbox`)

| Operation | Route | Notes |
|---|---|---|
| `reviews.list` | `GET /v1/reviews` | `inboxIds[]` (up to 50), `recommendation` (`positive`, `negative`, `unknown`), `includeDeleted`, `from` (inclusive) / `to` (exclusive) on first-seen time (ISO 8601 with offset), `limit` 1-100 (20), `cursor`. Newest first seen first; the cursor carries the time to the microsecond. Each row: reviewer, `conversationId` (the reviewer's thread), exact `conversationCount`, `inboxConnected`. |
| `reviews.get` | `GET /v1/reviews/{id}` | One review. A review of another workspace, or outside a member's scope, is 404. |
| `reviews.reply` | `POST /v1/reviews/{id}/reply` | `text` (1-8000) and / or `mediaLibraryFileId` (one image: a file that is not an image is 422 `validation` on `mediaLibraryFileId`, an unknown one 404, both before anything is created; a channel that cannot carry it answers 422 `imagesNotSupportedOnChannel`). Queued as a comment reply to the review message (`POST /{post_id}/comments`); follow it with `messages.get`. |

Replies to a comment under a review use `messages.create` on that comment's conversation with `replyToMessageId` and `replyToMessageCreatedAt` (a review conversation takes nothing else: no flow, products, private reply, template or message without a target).

`conversations.list` accepts `kind=review`; `replyState=unreplied` works unchanged on review threads.

### Errors

| Code | Status | When |
|---|---|---|
| `reviewUnavailable` | 409 | `data.reason`: `deleted` (removed or gone), `inboxDisconnected`, `detailsNotReceived` (only comments were seen), `rootNotFound` (there is no review message you can reply to). Declared on `reviews.reply` and `messages.create`. |
| `reviewInboxMismatch` | 422 | The reply would go through another inbox than the review's. |
| `reviewActionNotSupported`, `reviewReplyTargetRequired`, `reviewReplyTargetInvalid` | 422 | `messages.create` into a review conversation (see above). |
| `reviewMessageNotModeratable` | 422 | See the moderation table in `docs/inbox-filters.md`: the review message cannot be edited, deleted, liked or hidden; a comment under it can be deleted, liked and hidden but not edited; our own reply can be edited and deleted but not liked or hidden. |

### Which inbox a reply uses

A contact can have several inboxes. For a review conversation every sender (`resolveContactInboxForConversation`, so the inbox composer, `messages.create`, `reviews.reply` and the other callers) uses the contact inbox on the review's own inbox, not the contact's most recently active one; a caller `inboxId` naming another inbox is `reviewInboxMismatch`.

### Member scope

A member limited to assigned conversations sees a review when one of its conversations is assigned to them or their inbox teams; `conversationCount` counts only those. `reviews.reply` answers 409 `rootNotFound` both when the reviewer has no thread and when it exists outside the member's scope (identical status, code and body, and no extra query), so a hidden thread is never hinted at. Other operations that resolve the contact inbox of a review conversation (`appointments.book`, `appointments.createBookingLink`, `metaCapiEvents.create`) also declare `reviewUnavailable` and `reviewInboxMismatch`. A workspace token sees every review, including one with no conversation.

### Retention

When the reviewer removes a review, its text is cleared here and the review message and the replies directly under it are marked deleted; other people's comment threads on the review, and replies to replies, are kept.

## Builder

The inbox shows reviews through the Reviews toolbar item (`kind=review`, optional `recommendation`: Recommends, Doesn't recommend), a thumb pill on the conversation row, a header on the thread and review-aware message actions and composer. The behaviour, the states and the URL rules are in `docs/inbox-filters.md` ("Reviews item" and "Review rows and thread"); the specs in `docs/inbox-filters-testing.md`. Every review string is under `inboxFilters.rail.reviews*` and the `reviews.*` namespace of the 21 locale files; the product name in them (`reviews.unavailable`, `reviews.rootReplyFailed`) comes from the tenant's settings, never from a literal.

## Last line in the worker

The chat worker runs `checkReviewChatJob` (`apps/worker/src/chat/utils/review-chat-guard.ts`) before a chat job touches a review conversation, and refuses what it does not list. It lets through a public reply to one of the review's comments (`sendChannelMessage` with a comment parent, never a private reply), the edit and delete of our own replies, and the delete and like / hide of the comments under the review. Flows, templates, typing and automated responses are always refused, and so is any change to the review message itself. The review message is identified by `message.sourceId === Review.providerReviewKey`, so a review whose row is gone cannot prove a message is not the review message and refuses.

## Indexes

- The review list order is `Review_workspaceId_createdAt_id_idx` (`createdAt DESC NULLS LAST, id DESC NULLS LAST`; the cursor is a row comparison on the same two keys and a forged one is a 400 `invalidCursor`). Exact anchor lookups (`sourceId = 'review:<id>'`: counts, the reviewer's thread, member scope) use `Conversation_workspaceId_sourceId_lastActivityAt_id_idx`.
- `kind=review` on the conversation list reads `sourceId LIKE 'review:%'`. Two partial indexes, one per list order, serve it: `Conversation_workspaceId_lastActivityAt_id_review_idx` on `("workspaceId", "lastActivityAt" DESC NULLS LAST, "id" DESC NULLS LAST)` (`order=recentActivity`) and `Conversation_workspaceId_contactRepliedAt_id_review_idx` on `("workspaceId", "contactRepliedAt", "id")` (`order=waitingLongest`), both `WHERE "sourceId" LIKE 'review:%'`. The predicate comes from one constant (`REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL`) read by both the indexes and `isReviewConversationSql`, so the planner can always prove the query implies them. They replace the first `Conversation_workspaceId_sourceId_review_idx` (`("workspaceId", "sourceId")`), which found the threads but not in order.
- Why the order matters: every list query also checks that the thread's contact is not blocked (`EXISTS ... "blockedAt" IS NULL`). When the index does not return the rows in the list order, the planner joins every review thread of the workspace to its contact and only then sorts and cuts the page, so the cost grows with the workspace's review threads (5,000 threads: 15,109-20,109 buffers per page, of which 15,000-20,000 are `Contact_pkey` probes). Walking an order index, the join stops after the page's rows. The `recentActivity` sort is written `lastActivityAt DESC NULLS LAST, id DESC NULLS LAST` (it used to lead with a `lastActivityAt IS NULL` key, which no index can return, so no list, review or not, could stop at the page); the rows come out in the same order.
- Measured with the rendered list SQL (`inbox-list-source-plan.test.ts` seed: 60k conversations, 5,000 review threads, all awaiting a reply), buffers per page before and after: `kind=review` 15,109 to 157; `order=waitingLongest` 15,109 to 156; a cursor 1,500 / 4,500 threads deep 10,618 / 1,618 to 190 / 257; `recommendation=positive` 6,120 to 325; member scope 18 to 19. The direct list (`kind=direct`) also stops at the page on the existing `Conversation_workspaceId_lastActivityAt_id_idx`: 1,462 to 292.
- **Known limits.** The planner still sorts after the join where it estimates few matching rows: `replyState=unreplied` with `recentActivity` (15,113 in the seed, where every thread is unreplied), a `waitingLongest` cursor (its `>` / `=` branches become a BitmapOr: 4,523 for the 1,496 threads after it) and a rare recommendation whose review holds many threads (`negative`: 9,180 for the 3,005 threads of five reviews). Each reads the threads matching the filter, not every review thread.

## Release notes

Apply the `conversation_review_index` and `conversation_review_order_indexes` migrations before deploying 7d (`CREATE INDEX CONCURRENTLY`, verify `indisvalid` on both new indexes; the second drops `Conversation_workspaceId_sourceId_review_idx` with `DROP INDEX CONCURRENTLY` once they exist).

## Operations runbook

### The ingestion switch

Read at execution time, in the worker, by `reviewService.isAdmitted(workspaceId)` (`packages/business/src/review/keys.ts`, the only reader):

- `REVIEW_INGESTION_ENABLED` (default `false`) is the kill switch.
- `REVIEW_INGESTION_WORKSPACE_IDS` is a comma list of workspace ids (the canary allowlist). Empty means every workspace once the switch is on.

Off, or a workspace not on the list: a `ratings` review add, edit or removal, a `ratings` comment add, and a `ratings` comment edit or removal are dropped and logged as `reviewEventNotAdmitted`. A `feed` comment on a review key is stored as an ordinary post comment (no review lookup). Stored review rows stay listed and replyable, the API, the UI and the guards keep working, and `feed` edits and removals still apply by comment id.

Admission is decided when the job runs, not when it was received: a job received while on but processed while off is dropped, one received while off but processed after switching on is applied, and a handler already past its check finishes. A `ratings` removal dropped while off is lost, so the review stays live.

### Release order

1. Deploy the guards and classifier (every worker group, builder, realtime), then the schema (apply the migration only with the owner's explicit approval, off-peak), then the ingestion code with `REVIEW_INGESTION_ENABLED=false`. For the ingestion code deploy every worker group first and the builder after it (the builder hosts the webhook that produces the jobs); confirm every integration worker runs it before the next step.
2. Deploy the API and the builder UI. With no rows yet the empty state of the review list shows.
3. Add `ratings` to the app-level Page subscription (Meta app settings). Only then can `ratings` events, and so `incomingReview` jobs, exist.
4. Run `pnpm --filter worker backfill:messenger-webhook-fields` so the connected Pages get the field, and check its per-Page `ratings` report.
5. Mobile gate: the mobile app is not in this repo. Before the switch is on for any workspace, record the owner's decision: either a forced minimum mobile version that reads `kind` (or ignores unknown kinds), or older versions declared unsupported for review rows. "All" includes reviews; `kind=comment` never returns them.
6. The owner accepts the event-only history (a review first seen through an edit has no reviewer thread, and reviews written before the switch are not imported), the behaviours reviews inherit from ordinary comments, the possible duplicate placements of a comment (as a post comment and as a review comment) and the off-state contract above.
7. Canary: `REVIEW_INGESTION_ENABLED=true` and `REVIEW_INGESTION_WORKSPACE_IDS=<workspaces whose Pages have reviews>`. The list must exclude every production customer Page the owner names. Watch the telemetry below.
8. Open to all: unset `REVIEW_INGESTION_WORKSPACE_IDS`.

### Rollback

To stop ingestion, set `REVIEW_INGESTION_ENABLED=false`. Once any review row exists, the oldest deployable version is the one with the guards, schema, ingestion, API and UI (readers and guards for the existing rows); before the first row, roll the steps back in reverse order.

### Telemetry

Pino lines with a stable `event` field and no review text:

| Question | Event | Fields |
|---|---|---|
| Which webhook shapes arrive, which are skipped | `reviewWebhookShape`, `reviewWebhookSkipped`, `reviewReaction` | `pageId`, `field`, `family`, `verb`, `keys`, `issuePaths` |
| Switch drops | `reviewEventNotAdmitted` | `inboxId`, `workspaceId`, `action` |
| Did replies to the review itself go through? | `reviewReply` (worker, one line per reply to the review message; never the text) | `conversationId`, `messageId`, `outcome` (`sent` / `failed`), and on failure the provider `code`, `subcode`, `type` |
| Gaps in the data | `reviewCommentOnDeletedReview`, `reviewEventOnDeletedReview`, `reviewWithoutReviewer`, `reviewEditRootNotFound` | `inboxId`, `reviewId` or `providerReviewKey` |
| Comment stored as both a review and a post comment (indicator only, with false positives and negatives) | `reviewCommentPostAnchorOverlap` | `inboxId`, `reviewId`, `commentId` |
| Does the reviewer already have a direct conversation (indirect evidence that the reviewer id matches the sender id) | `reviewReviewerMatch` | `matchedIndependentDirect` |

`reviewWebhookSkipped` is logged at warn, the others at info. Canary exit: at least 14 days with 20 review events and 20 comment events, no `reviewWebhookSkipped` of a family that would change data, a reviewer match seen for at least 10 reviews, and the overlap and edit-root counts reported to the owner as indicators.
