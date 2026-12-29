# Scaling the messaging substrate

Operational companion to `docs/adr/0004-messaging-substrate-scaling-path.md`. This
document does not restate the decision — see the ADR for the rationale and the
tier-2 swap seams. It covers deployment topology, the drain procedure, and the
retention-formula worked example.

## Deployment topology

| Role | Env var (falls back in order) | Image for a module-capable OSS deploy | Why |
|---|---|---|---|
| Queue — hot (`integration`, `chat`, `notification`, `low`, `callTranscription`, `whatsappVoipSignaling`, `adsLeadIntake`) | `REDIS_QUEUE_URL` → `REDIS_URL` | `redis:8-alpine` or Valkey 8+ | Latency-sensitive BullMQ, event-stream, and plain-KV work. |
| Queue — bulk (`aiAgent`, `heavy`, `default`, `schedule`, `trigger`, `webhook`, `quota`, `profileSnapshot`, `leaderboard`, `contactInfoCapture`, `adsAttribution`, `postPublish`, `postStudio`, `webhookDelivery`) | `REDIS_QUEUE_BULK_URL` → `REDIS_QUEUE_URL` → `REDIS_URL` | `redis:8-alpine` or Valkey 8+ | Background/export work that can burst; isolating it protects hot-path latency. |
| Sequence scheduler | `REDIS_SEQUENCE_URL` → `REDIS_URL` | `redis:8-alpine` or Valkey 8+ | zset + Redlock coordination across 256 hash buckets. |
| Cache / distributed lock / MAC bloom filter | `REDIS_CACHE_URL` → `REDIS_URL` | `redis:8-alpine`, or Dragonfly, or Valkey **with** `valkey-bloom` loaded | `packages/redis/src/bloom-filter.ts` issues `BF.RESERVE`/`BF.ADD`. Plain `valkey/valkey` rejects these commands and silently breaks MAC counting. |
| Event streams (`events:message`, `events:analytics-dashboard`, `events:error-log`, `flow:events`) | `REDIS_QUEUE_URL` → `REDIS_URL` (shares hot) | `redis:8-alpine` or Valkey 8+ until tier-2 | Redis Streams with consumer groups; ceiling is `MAXLEN` retention, not throughput. |
| Realtime streams + revoke markers | `REDIS_REALTIME_URL` → `REDIS_URL` | `redis:8-alpine` or Valkey 8+ | Streams without consumer groups; capped at five-minute retention, so an eviction-tolerant configuration is acceptable. |

The `sequenceScheduler` BullMQ queue always uses `sequenceConnections`
(`packages/redis/src/connections/sequence-connection.ts`) — it is never affected by
the hot/bulk queue-group split described below.

Every URL is optional and falls back to `REDIS_URL`, so a fresh clone with no
role-specific env vars set runs today's single-instance topology unchanged.

## Worker process modes

The worker image defaults to `worker standalone`, which co-locates core queue
consumers, the schedule worker, and sequence workers in one Node process. This
loads the shared application graph once and is the appropriate topology for a
memory-constrained single-node deployment.

Use `worker core` while developing to omit schedules and sequence processing.
Use `worker <name>` to isolate a workload when CPU, event-loop latency, or
database-pool contention requires it; `worker heavy` is the usual candidate.
`worker all` remains available for the legacy one-process-per-worker topology.
Set `WORKER_MAX_OLD_SPACE_MB` to cap each child process; it has no default and
does not cap `standalone` or individually selected workers. Consolidated modes
default `WORKER_SHUTDOWN_TIMEOUT_MS` to 8 seconds. Other modes drain until the
orchestrator stops them unless that variable is set; keep any configured
deadline below the orchestrator stop grace period.

Set the orchestrator stop grace period to at least
`WORKER_SHUTDOWN_TIMEOUT_MS` + 2 seconds; about 30 seconds is a sensible value
for consolidated mode. A job still running at the deadline is not lost: the
integration and heavy workers keep their long job locks (10 minutes for
integration, at least 5 minutes for heavy), so BullMQ redelivers an abandoned
job once its lock expires. The locks stay long because `standalone` shares one
event loop, so a job must not be redelivered while it is still running.
A fatal error (`uncaughtException`/`unhandledRejection`) drains for at most 30
seconds when `WORKER_SHUTDOWN_TIMEOUT_MS` is unset.

### Posts AI worker (`postStudio`)

AI images, videos and drafts for Posts run on their own `postStudio` queue
(bulk Redis group): each job is a model call or an ffmpeg render that can run for
minutes, so it never shares slots with publishing. The worker image includes
`ffmpeg` (`FFMPEG_PATH`, default `ffmpeg`).

- **Default:** nothing to set. The heavy worker hosts the queue's consumer
  (`POST_STUDIO_IN_CORE=true`), so `worker heavy`, `worker core` and
  `worker standalone` all consume it and no extra service is needed; `worker all`
  keeps it in its own process. It has its own slots and lock, so a model call or
  render never holds a heavy step's slot, but a render shares the container's
  CPU with heavy and media normalization.
- **Dedicated server:** on every existing server set `POST_STUDIO_IN_CORE=false`,
  and run the dedicated one with `worker post-studio`. That entry ignores
  `POST_STUDIO_IN_CORE`. Size it with `POST_STUDIO_WORKER_CONCURRENCY` (1 to 4,
  default 1): a render is CPU and memory heavy.
- **No automatic retry.** A job has one BullMQ attempt, and a stalled job fails
  instead of running again, so paid work is never submitted twice. Recovery
  belongs to the `AiMediaJob` row: its lease, and a sweeper
  (`reconcileStaleAiMediaJobs`, every minute on the schedule worker) that enqueues
  again a job nobody claimed, resumes a lost one only when that is free
  (unpaid work, or paid work whose provider task id was stored), and fails the
  rest (`resultUnknown`, `workerUnavailable`). Without any sweeper (an old
  worker) readers still treat an overdue row as failed, so limits never jam.
- **Rollout and rollback:** migration, then worker, then builder. To roll back,
  roll back the builder first, wait until the queue is drained or 10 minutes
  have passed, then the worker; the table and columns stay.
- **Shutdown:** a job abandoned at the deadline is not redelivered; its row is
  settled by the sweeper once its lease runs out (2 minutes without a heartbeat:
  a running job renews its lease every 40 seconds while it works, so a long model
  call or render is not mistaken for a dead worker).

### Media normalize worker (`mediaNormalize`)

Uploaded and imported media-library files are re-encoded to what the networks
accept (images to a supported format and size, videos to H.264/AAC MP4 with
faststart) on their own `mediaNormalize` queue (bulk Redis group): a re-encode
is minutes of CPU and must never share slots with chat or publishing. Job types
are `normalizeImage` and `normalizeVideo` (one job per file, id
`media-normalize-<fileId>`, two attempts with a 60 s exponential backoff). The
worker image includes `ffmpeg` and `ffprobe` (`FFMPEG_PATH`, `FFPROBE_PATH`,
defaults `ffmpeg` and `ffprobe`); the probe reads the upload before it is
converted.

- **Process:** the heavy worker hosts it (`MEDIA_NORMALIZE_IN_CORE=true`, the
  default), so `worker heavy`, `worker core` and `worker standalone` all consume
  it and no extra service is needed; `worker all` keeps it in its own process.
  It has its own slots and lock, so a re-encode never holds a heavy step's slot,
  but the two share the container's CPU: ffmpeg can use most of 2 CPUs on a 4K
  video. `worker media-normalize` runs it alone (entry
  `src/media-normalize/worker.ts`, it ignores the flag). To move re-encodes to a
  dedicated server, set `MEDIA_NORMALIZE_IN_CORE=false` on every
  existing server and run `worker media-normalize` on the new one. Size it with
  `MEDIA_NORMALIZE_WORKER_CONCURRENCY` (1 to 4, default 1). Its job lock is 35
  minutes so a long re-encode is not redelivered.
- **Recovery:** the `MediaLibraryFile` row stays `processing` until a job
  settles it; the hourly schedule job `requeueStuckMediaNormalize` enqueues a
  lost one again (the job id dedupes one still waiting).
- **Rollout:** a worker that predates the queue never consumes it; the jobs wait
  until a new worker starts, so deploy the worker before the builder.

### Database pool sizing

`DATABASE_POOL_MAX` and `SHARD_POOL_MAX` control PostgreSQL connections per
process and default to `10`. The worker Docker entrypoint defaults
`DATABASE_POOL_MAX` to `80` and `SHARD_POOL_MAX` to `40` for the consolidated
`worker standalone` and `worker core` modes; an explicit value wins. Size
replicas so that

```text
replicas × (DATABASE_POOL_MAX + shards × SHARD_POOL_MAX) ≤ max_connections
```

Those processes share each pool across about 350 concurrent job slots in total
(trigger `100`, sequence `100`, webhook `50`, …):
raise the pool limits or lower `*_WORKER_CONCURRENCY` — especially trigger
(`100`), webhook (`50`), and low (`30`) — while keeping total connections across
builder, worker, realtime, MCP, and isolated worker processes below PostgreSQL
`max_connections`.

**Leaderboard rankings live on the cache role.** `lb:{id}:rank` sorted sets
(~100 bytes per participant, measured on Redis 8; only for active/paused
leaderboards) use `REDIS_CACHE_URL`. With no `REDIS_CACHE_URL` they share the
BullMQ instance, which must run `noeviction` — so if memory fills, writes fail
for the queues too. The hourly `maintainLeaderboardRankings` cron logs Redis
`used_memory` and errors above 512 MB. For many large leaderboards, give the
cache role its own instance with `maxmemory` + `allkeys-lru`: the rankings are
rebuilt from Postgres on demand, so eviction is safe there. See
`docs/leaderboard.md`.

## Queue design & tuning

How a customer's message becomes a reply, and which knobs move latency.

**One job per flow step.** Every step of a flow is its own `sendFlow` job on the
`integration` queue. A step that sends a message holds its integration slot while it
waits for the `chat` queue to finish the send (`waitForChatJobCompletion`, up to
`CHAT_JOB_WAIT_TIMEOUT_MS`, default 120 s). The next step runs when the provider
accepted the send, not when the delivered webhook arrives. So an integration slot is
mostly idle I/O wait, and the `chat` queue looks nearly empty even when `integration`
is backed up. Throughput is roughly
`INTEGRATION_WORKER_CONCURRENCY ÷ round-trip of one send`.

**Priority ladder on `integration`.** BullMQ runs every unprioritized job before any
prioritized one; among prioritized jobs a lower number goes first.

| Priority | Jobs |
|---|---|
| none (0) | Live traffic: incoming messages, postbacks, quick replies, automated replies, and every step, branch or timer resume of those flow runs |
| `BROADCAST_SEND_PRIORITY` / `SEQUENCE_SEND_PRIORITY` (5) | Every step of a broadcast or sequence run (chosen by `metadata.type`) |
| `MISSED_COMMENT_REPLAY_PRIORITY` (10) | Missed-comment replays |

A running flow's next step deliberately has no priority: BullMQ takes a prioritized job
only when no unprioritized one is waiting, so a lower tier for continuations would let new
conversations stall a flow half-way through indefinitely under sustained load. Live jobs
stay in FIFO order with each other. `flowContinuationJobOptions` (`packages/worker-config`)
is the one place that maps a job's `metadata` to its tier; add new mass-send types to its
table.

**Bookkeeping ingress runs on `low`.** `enqueueIntegrationJob` routes read receipts
(`contactMarkAsRead`), delivery statuses (`messageStatus`) and channel echoes
(`incomingMessageEcho`: Messenger/Instagram `is_echo`, Zalo `oa_send_*`, TikTok
`im_send_msg`) to the `low` queue, where the `low` worker runs the same handlers.
Nobody waits on them, and each sent message otherwise adds two receipt jobs ahead of
the customer's next message. Two consequences:

- A delivery status stays on `integration` when it can continue a flow: a WhatsApp
  template whose Delivered/Failed button leads to another node. The chat worker records
  a marker (`messageStatusBranchService`, Redis, 24 hours) with the statuses whose button
  is wired when it sends such a template, and builder ingress stamps `continuesFlow` on
  a matching status (a `read` receipt, or a status whose button is not wired, goes to
  `low`). If the marker is
  missing (Redis down, expired) the status goes to `low` and the branch still runs, only
  later.
- Outbound message webhook deliveries (`docs/outbound-webhooks.md`) have their own `webhookDelivery` queue (bulk Redis connection), consumed inside the `low` worker process at `WEBHOOK_DELIVERY_CONCURRENCY`, so a tenant's broadcast never delays receipts. `WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK` caps one webhook across all processes.
- Echoes and statuses can lag by the depth of `low`. Bulk producers on `low` (attachment
  mirroring, avatar mirroring, missed-comment replay) use `LOW_BULK_PRIORITY` so these
  always pass them. Read marks (`contactLastReadAt`) are advance-only, so concurrent or
  out-of-order receipts never move them back.

**Deploy order.** Ship the worker before the builder. The integration worker keeps the
old `messageStatus` / `contactMarkAsRead` cases to drain what is already queued, and the
`low` worker must understand the new routing before the builder produces it. A status
that was queued on `integration` before the switch and is redelivered afterwards can run
twice across the two queues during the cutover; the handlers are idempotent.

**Rollback order.** Roll back the builder before the worker. An older `low` worker does not
know the new job types: it logs `Unhandled low job type` and completes them, so receipts
and echoes routed to `low` by a newer builder would be dropped.

**Observing it.** The integration worker logs `Queue depth` every 60 s for
`integration`, `chat` and `low` (`waiting`, `prioritized`, `delayed`, `active`). Many
`waiting` on `integration` means more integration concurrency; many on `chat` means more
`CHAT_WORKER_CONCURRENCY`; `prioritized` holds broadcast, sequence and replay sends that
wait behind live traffic by design.

**Sizing for roughly 3,000–4,000 messages per hour with flows.** The defaults
(`INTEGRATION_WORKER_CONCURRENCY=10`, `CHAT_WORKER_CONCURRENCY=5`) are conservative
because every slot is a database connection. Start with integration `30`–`50` and chat
at least half of it, raise `DATABASE_POOL_MAX` per the formula in
[Database pool sizing](#database-pool-sizing), and run `worker integration`,
`worker chat` and `worker low` as separate processes so bookkeeping and sends never
share an event loop with flow execution.

## Enabling the hot/bulk queue split

1. Provision a second Redis/Valkey instance.
2. Set `REDIS_QUEUE_BULK_URL` in every process that enqueues or consumes bulk jobs: all
   worker processes (hot workers enqueue `aiAgent`/`heavy`; image-reader waits
   on heavy `QueueEvents`; the `low` worker also consumes `profileSnapshot`) and `apps/builder` (quota/default/heavy jobs and Bull
   Board).
3. **Drain the bulk queues before restarting workers on the new URL.** In-flight
   jobs and registered `upsertJobScheduler` repeatable-job entries live on the old
   instance's queue keys and are not migrated automatically — they would become
   invisible to a worker pointed at the new URL. Drain by:
   - Pausing non-schedule producers of new bulk jobs (or accepting the small window
     of jobs landing on the old instance during cutover).
   - Removing every old `schedule` job scheduler with BullMQ's
     `Queue.removeJobScheduler`, using the scheduler IDs registered in
     `apps/worker/src/schedule/handlers/register-schedules.ts`. Do this before
     checking queue depth and prevent the old schedule worker from registering them
     again. A recurring scheduler always leaves its next delayed job on the old
     instance, so the queue cannot otherwise drain.
   - Letting the old schedule worker process the remaining ordinary `schedule`
     jobs, then waiting for `aiAgent`, `heavy`, `default`, `schedule`, `trigger`,
     `webhook`, and `quota` to reach zero active + waiting + delayed jobs on the old
     instance (`redis-cli --scan --pattern 'bull:<queue>:*'` per queue, or the
     BullMQ dashboard).
   - Re-registering the cron entries once workers using `REDIS_QUEUE_BULK_URL` are
     up — `upsertJobScheduler` recreates them idempotently against the new instance.
4. Restart every producer and consumer with the new env var: all workers and
   `apps/builder`. The enterprise `quota-worker` consumes `quota` and must receive
   the same bulk URL.
5. Verify the split: `redis-cli --scan --pattern 'bull:heavy:*'` should return
   matches on the new instance and be empty on the old one; `bull:integration:*`
   should remain on the original instance.

Rolling back is symmetric: unset `REDIS_QUEUE_BULK_URL`, drain the bulk queues on the
dedicated instance the same way, and restart bulk workers.

## Retention formula, worked example

For a Redis Streams event bus:

```text
retention_minutes ≈ maxLen / (events_per_second × 60)
```

`events:message` is capped at `maxLen = 100_000`
(`packages/event-bus/src/message/event-bus.ts`). At a sustained 50 events/second:

```text
retention_minutes ≈ 100_000 / (50 × 60) ≈ 33 minutes
```

That is below the recommended 60-minute floor (the longest consumer outage the
deployment should survive without data loss), so at 50 events/second sustained,
`events:message` is a tier-2 JetStream migration candidate per the ADR's numeric
trigger. At 20 events/second the same stream retains ~83 minutes — above the floor,
no migration needed yet. Recompute this per deployment against its actual sustained
throughput, not peak.

`events:analytics-dashboard` is capped at `maxLen = 500_000`
(`packages/event-bus/src/dashboard/event-bus.ts`), giving five times the retention of
`events:message` at the same event rate.

## Message shard records

Attachment reads and writes look for a message's rows on every registered message
shard (`MessageShardConnectionManager.discoverReadableShards()`: the `MessageShard`
records, main included, or the main database alone while none is registered),
because a message can live on any shard, not only the workspace's write shard.
The record list is cached for 30 seconds and cleared by `invalidateShardingCache`.

- Every registered shard record is readable. An unreachable record fails attachment
  lookups, attachment edits and attachment writes with a storage error whose cause names
  the shard (`Shard <id> health check failed`); the media proxy then shows the
  temporary "processing" placeholder instead of a 500. Reads are not served partially.
- Delete or archive a shard record only after its data is gone (moved or purged).
  A record left pointing at a database that is down or removed blocks those
  operations for every workspace until the record is removed.
- A main-database record and the main database itself are queried once, not twice.

## Conversation message floor

`ConversationMessageFloor` (one row per `(workspaceId, conversationId)`, column
`oldestMessageAt`) exists on **every** message database: the main DB and each external
shard. It says "this database holds messages of this conversation, none older than
`oldestMessageAt`", so a reader can bound the `Message` hypertable scan by time instead of
planning every chunk. It is kept by the `Message_conversation_message_floor_trigger` AFTER
INSERT trigger on `Message` (function `conversation_message_floor_on_insert`); no
application code writes it. Floors only go down, so deleting messages leaves a valid
(lower) floor. The only code that removes floor rows is the workspace purge's `ctid` stage
(`ConversationMessageFloor` in `workspace-purge/tables.ts`), and it runs on the **main
database only** (`workspaceLifecycleService` drains it through the main-database purge
repository). Floor rows on external shards are never purged. That is harmless: a leftover
floor is only lower than the rows, so a read starts earlier than needed and never hides a
row; the workspace's `Message` rows on the shard are removed by the shard purge.

The **marker** is the `_shard_meta` row `conversationMessageFloorVerifiedAt` of one
database. Its value is `<CONVERSATION_FLOOR_VERSION>:<xmin>`, where `xmin` is the
transaction id of the parent trigger's `pg_trigger` row when verify passed. It means:
"every conversation with a `Message` row here has a floor at or below its oldest row". It
is written only by the floor verification script (never by a migration).
`readConversationFloorState` trusts it only while its value equals the version plus the
CURRENT `xmin` of the trigger row AND the trigger is enabled (`tgenabled = 'O'`) on the
`Message` hypertable (a runtime check of the hypertable only; the verification script
checks the trigger on every chunk), and reads the floors in the same statement (one round trip per database).
Any `DISABLE TRIGGER` / `ENABLE TRIGGER` / `DROP` + `CREATE TRIGGER` rewrites the trigger
row, so it invalidates the marker by itself: inserts made while the trigger was off can
never be hidden behind a marker from before. A marker in the old format (just the
version, written before this binding) is not trusted either: the database is read
unbounded (slower, never wrong) until `--mode=verify` is run again on it.
Floors and the marker are read from the primary, never a replica, and never cached.

### How the timeline reader uses floors

`listByConversation`, `listComments` and the contact-inbox listing read through
`sharding/message/repository/timeline-reader/`, not one shard after another.
`countComments` only uses its plan (which databases, from which floor) and counts in each
database itself:

- **Every readable database** (`discoverReadableShards`, main included, one per physical
  database; one that cannot be reached is reported as unavailable) is read in parallel after
  the SAME public cursor `(createdAt exact text, id)`.
  Shards overlap in time (writes move shards when one is added; back-dated imports land on
  the current write shard), so the rows are merged by exact microsecond text, then numeric
  id, and a row on two databases counts once. The cursor needs no shard id; an old cursor's
  `shardId` is accepted and ignored.
- `conversation-floor-plan.ts` decides per database and conversation: **skip** (verified
  database, no floor row: no row here, the database is not queried), **bounded** (verified,
  floor row present: read from `getSafeSinceTime(floor)`, the start of the previous hour),
  **unbounded** (no verified marker on that database: read as before the floor existed). A listing by contact inbox only never uses floors.
- `window-queries.ts` (`planWindows`) splits a bounded database into disjoint windows read newest first until
  `limit + 1` rows are in hand: the first has no upper bound (the keyset is its upper
  edge), then 7, 30, 90 and 365 days back from the cursor (or now), then down to the
  floor. A window edge is never a cursor. A page of a recent conversation plans only the
  chunks of one 7-day window instead of every chunk of the hypertable.
- Failure: the **inbox fails closed** (a database that cannot be reached or read fails the page with
  a retryable storage error, never a page with a cursor that skips its rows); **comments**
  keep `hasPartialResults` but a partial page has no next cursor. This includes a database
  whose connection fails when first opened.
- The first inbox page sends no default cursor (a stale `ContactInbox.lastMessageAt` would
  hide newer rows) and no time bound from the conversation's `createdAt` (history imports
  insert rows older than it).

### Contact-inbox reads and deletes have no guessed lower bound

"Delete my data", "show my data", contact deletion (message cleanup) and the first-reply
check (`hasIncomingBefore`) used to bound their SQL by `firstInteractionAt ?? createdAt`.
That date is not a floor: system, thread-control and AI messages do not move it, a history
import writes messages before it moves, and some values are corrupted, so older messages
were skipped (and, for the delete, kept). They now take the contact's `conversationIds`
(`hasIncomingBefore`: its `conversationId`) only to PLAN like the timeline reader: every
readable database, skipped when floors are trusted and none of the conversations has a floor
row, read from the oldest floor when it has, from the beginning of time when the database has no
verified marker or the conversations are unknown. The row predicate of the delete and the export is
the workspace and the contact inbox, as before: a conversation list never hides a row.
Reads run window by window (`planWindows`); `hasIncomingBefore` filters by its one direct
conversation (a contact has one) and stops at the first window with a row, so the common
answer reads one 7-day window. Until a database is verified, a sparse or old conversation costs up
to 5 window queries per read there (the last one plans every chunk), and the first-reply check
(`hasIncomingBefore`) can run all windows once for a contact whose earlier messages were only
comments. From the deploy on, every planned read also runs one small query per database on its
primary (trigger row, `_shard_meta` key, floor primary keys) to learn whether it is verified.
`hardDeleteAllByContactInbox` (`repository/contact-inbox-erase.ts`) names up to 200 rows per
window by a read and deletes exactly those with their attachments in one transaction that
continues after the previous batch's last `(createdAt, id)` and raises the decompression cap
to a finite 1,000,000 tuples; a window with no row writes nothing. A database that cannot be
planned or read fails the call. Floors are never deleted by a contact-inbox erase (a floor
left behind is only lower than the rows; one removed under a conversation another contact
inbox still has rows in would hide them); only workspace purge removes floor rows (main database only, see above).
Follow-up: "show my data" still returns the whole history in one array (an unbounded export);
streaming or a cap is a separate change because the API shape stays as is.

### The marker must be cleared and verification re-run

Toggling the PARENT trigger row (`DISABLE`/`ENABLE`, `DROP`/`CREATE` on `Message`) invalidates
the marker on its own, because the marker is bound to that row's `xmin`. Nothing else is
detected: operations on chunk-level triggers, replacing the trigger function,
`session_replication_role = replica` loads and any other trigger-bypassing import need
`--mode=clear-marker` BEFORE them, and backfill + verify after. The cases below do not
touch the parent trigger either, so delete the marker row on a database, then run the floor
verification script on it again (only the verify step below writes the marker), after any of:

- a restore or partial restore of that database (data and floors can come from different
  points in time);
- a bulk load or import run with the trigger off: `session_replication_role = replica`,
  `ALTER TABLE ... DISABLE TRIGGER` (refused on a columnstore hypertable, but
  `pg_trigger.tgenabled` can still be changed by a superuser), `DROP TRIGGER`, or a
  restore with `--disable-triggers`;
- `timescaledb.enable_direct_compress_insert` (or any other write path that bypasses row
  triggers on `Message`);
- any `Message` row copied between databases by something other than a normal insert
  (reshard, archive move).

```sql
DELETE FROM "_shard_meta" WHERE "key" = 'conversationMessageFloorVerifiedAt';
```

With the marker gone the database is read unbounded, exactly as before the floor existed.

### Deploy

- The migrations (`conversation_message_floor`, main Drizzle and shard SQL) run
  `CREATE TRIGGER` on the `Message` hypertable. It takes a lock on the hypertable and on
  every chunk (hundreds in production), so run it **off-peak**. Inserts wait while
  `CREATE TRIGGER` walks the chunks; reads are not blocked. The migrations are idempotent
  and can be re-run.
- **Migrate BEFORE deploying the code.** The workspace purge of the new code drains
  `ConversationMessageFloor` and fails with "relation does not exist" until the migration
  ran (main Drizzle migration and `db:migrate-shards`).
- Run this migration with the one-shot migrate command off-peak, and make sure
  `RUN_DB_MIGRATE` is NOT set for the code deploy (it would run the migration at builder
  start, at peak). Before running it, check
  `timescaledb_information.job_stats` and `pg_stat_activity` for a running compression
  job or a long purge/cleanup delete (they hold chunk locks for minutes); pause the
  compression policy (`alter_job(<id>, scheduled => false)`) for the run if needed and
  re-enable it afterwards.
- All chunk locks are taken in one transaction: make sure `max_locks_per_transaction` is
  comfortably above the chunk count (plus their indexes).
- A brand-new shard gets the table and trigger from `sharding/scripts/init-message-shard.sql`
  before it takes writes; the shard migration is a no-op there.
- The trigger is installed before any marker exists, so reads stay unbounded until a verify
  writes the marker. Backfill and verify every database.

### Rollout order (every step needs approval)

1. **Migrate** (main Drizzle migration and `db:migrate-shards`; see Deploy above), BEFORE the
   code is deployed, with `RUN_DB_MIGRATE` unset for the deploy.
2. **Deploy** the writer fix and the reader.
3. **1970 repair**, before the backfill. A floor that is too low only makes reads slower; it
   never hides messages, so the repair does not touch floors.
4. **Backfill** every database.
5. **Verify** every database (writes the marker; floors are used from then on).
6. **Audit**: every database must have the marker
   (`SELECT "value" FROM "_shard_meta" WHERE "key" = 'conversationMessageFloorVerifiedAt'`),
   and no `Message`/`Attachment` compression job may be left unscheduled:
   ```sql
   SELECT job_id, hypertable_name FROM timescaledb_information.jobs
   WHERE hypertable_schema = current_schema()
     AND hypertable_name IN ('Message', 'Attachment')
     AND proc_name = 'policy_compression' AND NOT scheduled;  -- must return no rows
   ```
   (and `_shard_meta` has no `compressionJobsPausedByFloorMaintenance` key).

### Compression jobs (paused by the scripts)

The compression/columnstore policy jobs rewrite chunks and take chunk locks; one running
beside these scripts can deadlock them. The backfill, verify and 1970 repair (`--apply`;
its dry run neither locks nor pauses) take the maintenance lock, then pause the
`policy_compression` jobs of `Message` and `Attachment` on the database they work on. They
wait for any running compression job to finish (10 minutes at most, then they re-enable and
fail), and re-enable only the jobs they paused (a job an operator had paused stays paused and
is logged at start as "left paused by someone else"). Do not run `compress_chunk` by hand
meanwhile.

Before pausing, a run writes the job ids to the `_shard_meta` key
`compressionJobsPausedByFloorMaintenance` (a JSON array) and deletes it after resuming. After
a hard kill (SIGKILL, power loss) the jobs stay paused, but the key survives: the next run
resumes the ids in it first, or resume them at once, under the maintenance lock, with
`db:conversation-floor -- --mode=resume-compression` (a no-op without a key). A key that is
not a JSON array of job ids is an error (the run fails and logs it), never "no jobs". When the
lock connection dies mid-run, the resume goes through another connection that first takes the
same maintenance lock without blocking and rereads the key; if another run holds the lock the
jobs and the key are left to it. A job that cannot be re-enabled keeps the key, prints the
`alter_job` SQL and the run exits non-zero (with the run's own error too, when both failed). Ctrl-C and SIGTERM of the backfill, verify and the repair stop
after the current batch and re-enable the jobs; a second Ctrl-C does not kill the process.
To resume by hand: `SELECT alter_job(<job_id>, scheduled => true)`.

These scripts need a DIRECT connection to each database, not PgBouncer in transaction pooling
(the maintenance lock is a session advisory lock).

### Backfill and verify (scripts, never run without approval)

One script, `packages/database/scripts/conversation-floor/cli.ts`, with a `--mode`. It acts on
every readable message database (main DB and each registered shard, one per physical
database), or one with `--shard=<MessageShard id>`: the target is picked from the registry
before any connection is made, so an unreachable unrelated shard does not block it (an id that
matches nothing is an error). Verify, clear-marker and backfill take a session advisory lock
(`hashtext('conversation-floor-maintenance')`) on the target database and fail fast with
"another floor maintenance run is active" when one holds it; the work runs on the connection
that holds the lock. A deadlock or serialization failure rolls a batch back and it is retried;
a lock timeout (55P03) is not retried: run the same command again and it resumes. Run every
command off-peak; the trigger must already be installed (the script refuses when it is
missing, disabled, or absent from any chunk).

```bash
# 1. backfill: chunk by chunk, lower-only sorted upserts, resumable
pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=backfill
#    Slice size: a compressed chunk is read whole (slicing would decompress it again and again),
#    an uncompressed one in 24 h batches; `--slice-hours=<n>` forces a width. Ctrl-C stops after
#    the current batch; rerun the same command to resume. The resume point is the `_shard_meta`
#    row `conversationMessageFloorBackfillCheckpoint` (removed when a run finishes); `--restart`
#    ignores it. `--statement-timeout-ms=<n>`.
# 2. verify; it removes the current marker first, then on success writes it again, otherwise
#    it prints counts and a few workspace:conversation samples and exits 1
pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=verify
# after a restore or a trigger-disabled bulk load: remove the marker, then repeat 1 and 2
pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=clear-marker
# after a hard kill of backfill/verify/repair: re-enable the compression jobs listed in the recovery key
pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=resume-compression
```

To estimate the time of a backfill, run verify on a database that has not been backfilled: it
reports the missing floors per chunk (`missingFloor`, `floorTooHigh` and the milliseconds of
that chunk), and writes no marker.

**Verify** takes the maintenance lock, then checks the chunks one by one, each in its own short
READ COMMITTED transaction under `statement_timeout` and `lock_timeout` (no long snapshot, so
vacuum is not held back), and writes the marker. It is the only writer of the marker. It
deletes the current marker right after taking the maintenance lock, committed on its own, before the trigger check and before pausing anything (readers read unbounded meanwhile: slower,
never wrong), so a failure anywhere (job listing, pause, wait timeout, cancel, a violation, a timeout, a lost connection) can never leave a marker behind. This is sound because floors only go down (trigger and backfill are
lower-only; nothing raises a floor), a floor row is deleted only by workspace purge, which
drains the floor table after `Message` (deleting messages never touches a floor), and a row
committed after its chunk was checked went through the floor trigger, so there is no older
writer to wait for. The trigger is verified enabled on every chunk before, and its catalog
row's `xmin` is compared again in the same transaction that writes the marker (the value
is `<version>:<xmin>`); a change rolls it back, so no marker is written. Existing markers in the old format are ignored by
readers: re-run verify on every database after deploying this change.

### 1970 repair (Messenger thread control)

`packages/database/scripts/repair-1970-timestamps.ts`; dry run by default (counts only). Run it
before the backfill; it does not touch floors.

```bash
pnpm --filter @chatbotx.io/database db:repair-1970-timestamps
pnpm --filter @chatbotx.io/database db:repair-1970-timestamps -- --apply
```

On every message database it finds `activity` / `system` rows before 1971 whose `sourceId` is
`thread-control[-context]:<contactInboxId>:<event>:<ms>` with `<ms>` equal to the row's own
`createdAt` in ms (a multiple of 1000) and `contentAttributes.type` in (`threadControl`,
`threadControlContext`). The old writer read a Unix-seconds value `s` as ms and floored it to
1000 ms, so the row only keeps `k = floor(s / 1000)`. The real second is recovered from the
row's snowflake id (the time it was written, at or just after the event), clamped into
`[k*1000, k*1000 + 999]`; rows clamped are counted (`clampedToWindow`). Per batch, in one
transaction, it inserts a copy with the SAME id at that second ×1000 and `sourceId` rewritten
to the same value (what the fixed writer produces when the recovered second is exact; otherwise
a later redelivery of that event is not deduped by `sourceId` and adds one more row), then
deletes the 1970 row. A row with another row of the same contact inbox, prefix and event
type inside the window (older or newer) is ambiguous (two real handovers of the same type
can be minutes apart) and is reported and left alone (`skippedMatch`), as is any other shape
(`skippedUnexpectedShape`). A match stored on another message database is not seen. These rows
are system activity written by the thread-control service: they have no attachments and are
never translated. `--apply` runs each database under the maintenance lock with the
compression jobs paused (see "Compression jobs"). If a run stops with 55P03 or 40P01, just
re-run it: moved rows are not candidates any more.

`ContactInbox.threadControlUpdatedAt` and `firstInteractionAt` (which never self-heals) are
repaired on the main DB, only for the contact inboxes of the 1970 thread-control rows (the
script reads their ids from each message database before moving the rows, so the UPDATEs are
primary-key lookups; neither column is indexed; the dry run counts with `COUNT(*)`), with one
guarded UPDATE per column: the epoch is multiplied by 1000
(`to_timestamp(extract(epoch from col) * 1000)`), only where the value is before 1971 and the
result lies between 2015-01-01 and one day ahead. Other values are left alone, a re-run matches
nothing, and a concurrent routing event wins. The result can be up to 999 s early. Deploy the
writer fix BEFORE this repair (the script reminds you). `lastMessageAt` heals with the next
message and is not touched.

#### Removing the duplicate 1970 rows

Rows the repair skipped (`skippedMatch`) are mostly the same event written again by the fixed
writer at the correct time, so the conversation shows the event twice (once in 1970).
`--delete-duplicates` removes a 1970 row only when everything points to the same event, and
keeps it at the first doubt:

- exactly ONE row of the same kind exists at the corrected time: same workspace, conversation
  and contact inbox, `sourceId` prefix `<kind>:<contactInboxId>:<event>:`, `createdAt` in the
  1000 s window of possible real seconds, and exactly one such 1970 row. None or two or more
  (`keptAmbiguous`): the 1970 row may stand for a different event of that window, so it is kept;
- that row is its exact twin (`keptNoExactTwin` otherwise): within 10 s of the corrected second
  (when the 1970 row was written, from its snowflake id, clamped into the window), not deleted, `messageType` `activity`, `senderType`
  `system`, same `contentType`, `senderId`, `text` and `contentAttributes` (exact jsonb
  equality). The writer derives `text` and `contentAttributes` only from the event, owner role,
  recovery reason, previous owner and handover note (`ROUTING_MESSAGES` and `writeMessage`,
  packages/business/src/thread-control/service.ts); none is time-derived;
- the 1970 row has no attachment (`keptAttachments` otherwise).

Each row is deleted by one statement that re-checks every condition (a twin removed or an
attachment added before that statement keeps the row: `keptChangedMeanwhile`), pinned to the row's segment of
the 1970 chunk, in its own short transaction. Re-running is safe.

Floors are NOT touched, and the floor marker stays. The affected conversations keep their floor
at the 1970 time, which is below every remaining row: a floor that is too low only makes a read
scan further, it never hides a message, and verify accepts it. Raising those floors online is not
safe: the insert trigger skips a floor already below the new row without taking a lock, so a
back-dated insert (WhatsApp coexist history import) racing the raise would be hidden.

Steps, per environment, on a DIRECT Postgres connection (a PgBouncer in transaction pooling
leaves the session advisory lock on a pooled connection, so the next run reports "Another floor
maintenance run is active"):

```bash
# 1. dry run: no lock, no pause; counts only
pnpm --filter @chatbotx.io/database db:repair-1970-timestamps -- --delete-duplicates
# 2. delete (maintenance lock held, compression paused and resumed)
pnpm --filter @chatbotx.io/database db:repair-1970-timestamps -- --delete-duplicates --apply
```

Expected output: `duplicates { candidates, deletable, keptAmbiguous, keptAttachments,
keptChangedMeanwhile, keptNoExactTwin, keptUnexpectedShape }`. Step 2 deletes
the `deletable` count of step 1 (or fewer, counted in `keptChangedMeanwhile`). The kept rows stay
in 1970 and are harmless.

Prod checks (light, single statements; do not aggregate over all of `Message`):

```sql
-- one chunk only: remaining 1970 rows
SELECT count(*) FROM "Message" WHERE "createdAt" < '1971-01-01';
-- marker state (unchanged by this cleanup)
SELECT "value" FROM "_shard_meta" WHERE "key" = 'conversationMessageFloorVerifiedAt';
```

### Stopping the use of floors

The trust marker is the only gate: floors are used exactly when the marker matches the live
parent trigger. To stop using floors at once, run
`pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=clear-marker`. It takes
effect on every pod immediately, and message lists read unbounded. It refuses while another
floor run (backfill, verify, 1970 repair) holds the maintenance lock; then remove the marker
directly on that database:
`DELETE FROM "_shard_meta" WHERE "key" = 'conversationMessageFloorVerifiedAt';`. To use floors
again, run verify. The table and trigger stay either way.

## Keyword queue entries with their timestamp

Keyword auto-reply queues each incoming message in Redis
(`automated-response:<conversation>-<contactInbox>:messages`) and a worker reads the queue a few
seconds later. The worker reads both the old key (bare message ids) and `<old key>:v2`
(`{ id, createdAt }` entries). It matches by id and scope, using `createdAt` only as a ±60 s
bound, so a value off by milliseconds or a few seconds of clock skew still finds the row.

Every writer pushes to `<old key>:v2`: `{ id, createdAt }` with the stored row's `createdAt` when
it is known (incoming messages, webchat, handoff re-entry), otherwise the bare id (the rich-button
fallback in `flow.ts`). That makes one ordered queue. The reader still drains the old key for
entries left from before the deploy, old key first.

The worker reads both keys, processes exactly those entries, then removes only them (one
`LREM key 1 <entry>` each). A message pushed meanwhile stays in the list, and its job is not
dropped: the enqueue uses BullMQ `deduplication.keepLastIfActive`, so an add that arrives while
the conversation's job runs is kept and run right after it. One job runs per conversation at a
time, so two jobs never take the same entry (the same option the inbox resync and the
welcome-flow sync use). Writers
push the entry BEFORE adding its job, so a job that runs at once finds it.

Before removing what it read, a job records the OTHER messages of its batch as taken by its
trigger (`<old key>:taken`, a hash: message id → trigger id, kept as long as the lists; a
one-message batch writes nothing). A job whose trigger is no longer queued stops before the next steps (router, AI
agent, default reply) only when its trigger is on record: another job read it with its batch and
answered it. With no record (its own earlier attempt took it, a worker of the previous release
cleared the list, or the record expired) the job goes on as before. It leaves later entries to
their own jobs.

When no keyword answered, the job takes the messages queued since it read its batch, right
before the AI agent reads the conversation (`claimQueuedMessagesForReply`), so one reply covers
them all, as when they come within the delay. They are recorded as taken by the trigger, so their
jobs stop. Taking stops at the first message a Keyword answers: it and every later one stay
queued for the next job, whose trigger is the last of them. The AI history (the cached context,
its first build and the database fallback) leaves out a customer message another job answers:
one still queued, or one stored after the trigger that the job did not take. Replies are never
left out, so the model sees what was already answered. A message stored after the claim (once
the AI is reading the conversation or writing) gets its own reply from the next job. A failed
claim fails the job: it may have taken messages already, and the retry finds them on record.

The lists expire after `max(5 × delay, 10800)` seconds, refreshed on every push (the delay is
at most 180 s). An entry is lost only if workers stay down or
backlogged for that long;
its job then still runs the AI / default reply for its trigger message, without the keyword
check.

Deploy note: workers still on the previous release clear BOTH keys after reading, so until every
worker runs this release a message pushed during an old worker's job can be dropped, exactly as
before this change. Nothing new is lost; the window closes once the rollout finishes.

## Cross-references

- `docs/deploy/2026-12-conversation-message-floor-upgrade.md` — the operator upgrade steps
  (migrate, deploy, 1970 repair, backfill, verify) and their success criteria.
- `docs/adr/0004-messaging-substrate-scaling-path.md` — the decision, the two tier-2
  swap seams, and the full numeric-trigger list.
- `docs/request-workflow.md` — how oRPC/server-action requests reach Drizzle; the
  queue roles here sit downstream of those mutations.
- `docs/websocket.md` — realtime broadcast, which `saveAndBroadcastMessage`
  (`apps/worker/src/integration/handlers/received-message.ts`) calls inside the
  per-conversation ingress lock described in ADR 0004.
