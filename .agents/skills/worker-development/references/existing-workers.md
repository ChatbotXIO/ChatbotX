# Existing Workers

| Worker | Queue | Entry |
|--------|-------|-------|
| integration | `integration` | `src/integration/worker.ts` |
| chat | `chat` | `src/chat/worker.ts` |
| ai-agent | `aiAgent` | `src/ai-agent/worker.ts` |
| heavy | `heavy` | `src/heavy/worker.ts` |
| default | `default` | `src/default/worker.ts` |
| trigger | `trigger` | `src/trigger/worker.ts` |
| webhook | `webhook` | `src/webhook/worker.ts` |
| schedule | (cron) | `src/schedule/worker.ts` |
| sequence-scheduler | `sequenceScheduler` | `src/sequence-scheduler/worker*.ts` |
| notification | `notification` | `src/notification/worker.ts` |
| low | `low` | `src/low/worker.ts` (also hosts the `webhookDelivery` queue consumer, own concurrency `WEBHOOK_DELIVERY_CONCURRENCY`: `deliver` wakes one `WebhookDelivery` row, `resume`/`drain` probe and drain a paused webhook; logic in `src/webhook-delivery/`; per-webhook in-flight cap in `permits.ts`; the `sweepWebhookDeliveries` schedule re-wakes lost rows) |
| marketing-message | `marketingMessage` | `src/marketing-message/worker.ts` |
| zalo-personal | — (`low`) | No queue or entry of its own: code in `src/zalo-personal/`, registered by `low/worker.ts` like `leaderboard/`. QR logins are `low` jobs (`LowJobAction.zaloPersonalQrLogin`, capped per process by `ZALO_PERSONAL_QR_CONCURRENCY`); `startZaloPersonal` starts the listener supervisor (one socket per account under a Redis lease; see `docs/zalo-personal.md`) |
| events | event-bus (not BullMQ) | `src/events/worker.ts` — `startWorker([...listeners])` from `@chatbotx.io/event-bus/worker` |

`queueNames` (`packages/worker-config/src/lib/types.ts:3`) also declares `broadcast` and
`quota`, which have queues but no dedicated worker entry — their jobs are consumed by the
workers above. Some queues get their own `Worker` (own concurrency) hosted inside an existing
process: `profileSnapshot`, `leaderboard`, `contactInfoCapture`, `adsAttribution` (conversation and phone attribution facts; `ADS_ATTRIBUTION_CONCURRENCY`, `ADS_ATTRIBUTION_JOBS_PER_SECOND`), `postPublish` (composed-post publishing), `zaloPersonal` (QR logins, plus the Zalo listener supervisor) and `temporaryFileDelivery` (staged `TemporaryFile`s delivered to a destination, today Meta Business Agent knowledge files; a new destination is registered in `src/temporary-file/destinations.ts`; `TEMPORARY_FILE_DELIVERY_CONCURRENCY`, global limiter `TEMPORARY_FILE_DELIVERY_MAX_PER_MINUTE`) in `src/low/worker.ts`, and `template` (template
install, sync, uninstall and fan-out) and `channelPostExport` (the "read from channel" comment exports of posts, concurrency `CHANNEL_POST_EXPORT_WORKER_CONCURRENCY`) in `src/default/worker.ts`. Marketing Messages
campaign steps have their own `marketingMessage` worker, while schedule crons enqueue them.
Check `apps/worker/tsdown.config.ts` for the authoritative entry list.

`mediaNormalize` (group `bulk`, `src/media-normalize/worker.ts`, concurrency `MEDIA_NORMALIZE_WORKER_CONCURRENCY`, 1 to 4, default 1) re-encodes uploaded and imported media-library files (job types `normalizeImage` / `normalizeVideo`, id `media-normalize-<fileId>`, 2 attempts). It is hosted by `src/heavy/worker.ts` (through `src/media-normalize/start.ts`), so `worker heavy` / `worker core` / `worker standalone` consume it unless `MEDIA_NORMALIZE_IN_CORE=false`; `worker media-normalize` runs it alone. It needs `ffmpeg` and `ffprobe` on the machine (`FFMPEG_PATH`, `FFPROBE_PATH`). A stuck `processing` row is re-enqueued by the hourly `requeueStuckMediaNormalize` schedule job.

`postStudio` (group `bulk`, `src/post-studio/worker.ts`, concurrency `POST_STUDIO_WORKER_CONCURRENCY`, 1 to 4, default 1) runs the Posts AI work (page profile, images, videos, carousels, plan drafts, AI series runs). It is hosted by `src/heavy/worker.ts` (through `src/post-studio/start.ts`), so `worker heavy` / `worker core` / `worker standalone` consume it unless `POST_STUDIO_IN_CORE=false`; `worker post-studio` runs it alone. One attempt and `maxStalledCount: 0` (paid work is never submitted twice); the minute `reconcileStaleAiMediaJobs` schedule job re-enqueues or fails overdue `AiMediaJob` rows.

The `low` queue is a workload-class queue too: besides media and replay backfill it hosts the
bookkeeping ingress that `enqueueIntegrationJob` routes off `integration` (`messageStatus`
without a flow branch, `contactMarkAsRead`, `incomingMessageEcho`), so a new "nobody waits
on this" webhook action is added to `isLowRoutedIntegrationJob` and `LowRoutedIntegrationJob`
(`packages/worker-config/src/queues/integration/index.ts`), not given a queue of its own.
Producers of bulk work on `low` set `priority: LOW_BULK_PRIORITY` so that ingress passes them.

`reconnectPublishFanOut` (`LowJobAction`, handler `processReconnectPublishFanOut` in `src/publish-destination/reconnect-fan-out.ts`) is a `low` job: when one Facebook Page reconnect cannot refresh every other Messenger and Instagram-via-Facebook inbox of the same person inline (100 pages / 20 s), the rest continues here. The payload carries the page tokens encrypted (never plaintext in Redis), the work is idempotent and guarded like the inline run (same workspace, same app client id, same stored authorizer, connected inbox only, never creates one), the job id dedups per workspace and Facebook user, and a job that runs out of its 5 minute budget enqueues the next hop, at most 10 (`docs/posts.md`, "Reconnect fan-out").

`refreshPublishDestinationAvatar` (`LowJobAction`, handler `refreshPublishDestinationAvatar` in `src/publish-destination/refresh-avatar.ts`) is a `low` job: fetches one inbox publish destination's Page/profile picture with the destination's own token (loaded in the worker, never in the payload), re-hosts it under `public/space/<workspaceId>/publish-destinations/<id>/` and stores the path in `PublishDestination.avatar`. Enqueued after a connect/reconnect (`captureInboxScopes`, delayed 10 s) and by the destinations list backfill (never fetched or older than 7 days, at most 20 per call); jobId `refresh-publish-destination-avatar-<id>` dedups. A failure back-dates `avatarFetchedAt` so the retry comes after a day; the job never throws for a network problem.

`backfillFirstCustomerMessageAt` (`LowJobAction`; handler in `apps/worker/src/backfill/first-customer-message-at.ts`) is a `low` job and carries the cursor in its payload: `{runStart (ISO), afterConversationId | null}` (`afterConversationId` is a numeric id of at most 18 digits). Live writers min-merge the marker (`LEAST`, NULL filled) with no job of their own; the backfill walks EVERY conversation created before `runStart` and only lowers or fills it: each job selects in SQL up to 1000 candidates (`FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE`) in id order over bounded primary-key scan windows (20 000 rows, at most 10 per job), reads the earliest contact message of every candidate of ALL its workspaces with one statement per database and age bucket (exact microsecond text, minimum over every database) and writes the WHOLE step in ONE transaction with one UPDATE whose predicate is in the statement (stored NULL or later; only those rows are locked, ascending id), clearing the origins a lowered marker supersedes in the same transaction (a failure rolls both back); `changedCount` counts the `RETURNING` rows, so a row a concurrent writer fixed is neither rewritten nor counted. Every statement of the step runs under the `60s` statement timeout constant; a cancelled statement throws, the job fails and BullMQ retries it (never skipped). Unless the end of the range was reached it queues the next job 0.5 s later with the same `runStart`. The job has no top-level `workspaceId` and no blocked-owner guard: frozen workspaces are processed too (a one-off derived-column backfill, an exception to invariant 15), so `resolveLowJobWorkspaceId` in `low/worker.ts` returns no workspace for this job type. It runs with `LOW_BULK_PRIORITY` and 3 attempts (exponential backoff from 60 s). Job id: `first-customer-message-backfill-<runStart ms>-<after|start>`, kept 7 days on both success and failure, so a stalled run resumes by retrying the retained failed job (or removing it, then re-adding its payload: a bare re-add under the same id is a duplicate). Nothing schedules it: start it right after the worker deploy with `pnpm --filter worker backfill:first-customer-message` (no arguments, `apps/worker/scripts/start-first-customer-message-backfill.ts`; a rerun is a full, safe pass), after the `EXPLAIN` is approved (`docs/inbox-filters.md`, "Backfill of `firstCustomerMessageAt`").

The `heavy` queue/worker is a **workload-class** queue, not a domain queue:
use it for bounded but RAM/CPU/I/O/model-heavy jobs that should not occupy
latency-sensitive domain workers. AI file processing, media generation,
speech/text conversion, document extraction, and image analysis are current
tenants. Future heavy workloads can join this queue with their own
`src/heavy/handlers/<domain-or-capability>/` handler area when the same
resource-isolation tradeoff applies.
