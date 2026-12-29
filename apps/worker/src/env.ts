import {
  postAiLimits,
  postAiLimitsEnvShape,
} from "@chatbotx.io/utils/post-ai-limits"
import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

const editionRule = z
  .enum(["community", "enterprise", "cloud"])
  .default("community")

export const DEFAULT_SCHEDULER_TICK_INTERVAL_MS = 5000
export const MIN_SCHEDULER_TICK_INTERVAL_MS = 100
export const MAX_SCHEDULER_TICK_INTERVAL_MS = 10_000

export const env = createEnv({
  server: {
    NEXT_PUBLIC_EDITION: editionRule,
    QUOTA_SYNC_INTERVAL_SECONDS: z.coerce.number().int().min(10).default(60),
    // Contact sync from AhaChat (docs/contact-sync.md): optional https base URL,
    // path included. Empty counts as unset: the integration is then off.
    AHACHAT_API_BASE_URL: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.url({ protocol: /^https$/ }).optional(),
    ),
    // The two AhaChat secrets (docs/contact-sync.md):
    // the API key sent and the hash key it signs with (never sent), each base64
    // of >= 32 random bytes. Validated where they are used: a bad value (a typo in the key id too) leaves
    // the sync off instead of stopping the process. The key id names the pair for rotation (default k1).
    AHACHAT_API_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().optional(),
    ),
    AHACHAT_HASH_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().optional(),
    ),
    AHACHAT_KEY_ID: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().optional(),
    ),
    // How often the sequence producer polls each of its buckets. Idle Redis
    // cost is `buckets x 2 x 1000 / interval` ZRANGEBYSCORE per second (256
    // buckets: ~102/s at 5000ms). Without backlog a due dispatch waits up to
    // one interval plus the tick time, once per step: every step goes back
    // through the bucket, so consecutive zero-delay steps each add one wait.
    // Backlog, lock contention or event-loop delay add more. Each tick claims
    // at most `claimLimit` (100) dispatches per bucket from each of the
    // schedule and retry sets, so a bucket sustains at most
    // `claimLimit x 1000 / interval` per set.
    SCHEDULER_TICK_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(MIN_SCHEDULER_TICK_INTERVAL_MS)
      .max(MAX_SCHEDULER_TICK_INTERVAL_MS)
      .default(DEFAULT_SCHEDULER_TICK_INTERVAL_MS),
    // Optional upper bound for draining every worker in the process on SIGTERM
    // (lib/shutdown). Consolidated Docker modes default below the 10s stop
    // timeout; for other modes, set this with the orchestrator grace period.
    WORKER_SHUTDOWN_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(600_000)
      .optional(),
    WEBHOOK_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(50),
    // Outbound message webhooks have their own `webhookDelivery` queue, consumed
    // inside the `low` worker process; a slot is idle I/O while the endpoint
    // answers, at most TIMEOUT_MS long.
    WEBHOOK_DELIVERY_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(20),
    // Deliveries of one webhook in flight at once (across every worker process),
    // so one webhook's backlog cannot take every slot; a wake-up over the cap is dropped and its row woken as slots free up.
    WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(4),
    // A dead or unreachable host fails within this (per resolved address).
    WEBHOOK_DELIVERY_CONNECT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(10_000)
      .default(1000),
    // Total time of one delivery request, response included.
    WEBHOOK_DELIVERY_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(10_000)
      .default(5000),
    // Seconds before each retry; its length + 1 is the attempts allowed.
    WEBHOOK_DELIVERY_RETRY_DELAYS: z
      .string()
      .regex(/^\d+(,\d+)*$/)
      .default("60,600")
      .transform((value) => value.split(",").map(Number))
      .refine(
        (delays) => delays.every((seconds) => seconds >= 1 && seconds <= 3600),
        "each delay must be 1 to 3600 seconds",
      ),
    // Consecutive failed attempts of one webhook that pause it.
    WEBHOOK_DELIVERY_BREAKER_THRESHOLD: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(20),
    WEBHOOK_DELIVERY_BREAKER_PAUSE_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3600)
      .default(600),
    // A slot is mostly idle I/O: a message step holds it while the `chat` queue
    // sends. Raise together with CHAT_WORKER_CONCURRENCY (keep chat at least half
    // of this) and DATABASE_POOL_MAX; see docs/scaling-messaging.md.
    INTEGRATION_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(10),
    // Every outbound send (comment replies, flow steps, broadcasts, inbox
    // messages) shares the `chat` queue, so its parallelism caps how fast any
    // of them leave. Defaults to the shared worker default.
    CHAT_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(5),
    // Emergency off switch for spreading a broadcast's per-minute batch over
    // the minute: only "false" turns it off. Read as a raw string (see
    // broadcast-send-plan.ts) because SKIP_ENV_CHECK skips this schema.
    BROADCAST_SPREAD_SENDS: z.string().optional(),
    // Light-but-bulky, low-priority jobs (Coexist/Customer-Scan media backfill)
    // run on their own `low` queue/worker so a historical-import burst never
    // starves the latency-sensitive integration queue. I/O-bound → higher
    // default than integration; tune per node bandwidth / Graph rate limits.
    LOW_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(30),
    // Template install / sync / uninstall jobs: each is one long transaction,
    // and saving a widely installed template fans out a sync per installation.
    // Kept small so that burst queues up instead of flooding Postgres.
    TEMPLATE_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(2),
    // Channel comment exports: each reads a channel page by page and may wait
    // minutes on its usage hints, so it mostly sleeps: I/O-bound, hence a higher
    // default. One workspace runs at most one (a cap in the start), which bounds
    // the load any single workspace puts on the channels.
    CHANNEL_POST_EXPORT_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10),
    // Leaderboard scoring jobs; bounded so a livestream comment burst queues
    // up instead of flooding Postgres.
    LEADERBOARD_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10),
    // FB Marketing Messages campaign steps (token snapshot, day start, send
    // batches). Each dispatch job is capped at ~45s of Meta calls.
    MARKETING_MESSAGE_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10),
    AI_AGENT_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(5),
    // The Posts AI worker (docs/scaling-messaging.md), hosted by the heavy
    // worker. `false` keeps it out of `worker heavy` / `worker core` /
    // `worker standalone` so a dedicated server (`worker post-studio`) runs it
    // alone; a lone `worker post-studio` ignores it.
    POST_STUDIO_IN_CORE: z.stringbool().default(true),
    // Each job is a model call or an ffmpeg render, so it stays small.
    POST_STUDIO_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(4)
      .default(1),
    // The ffmpeg binary video jobs run (the worker image installs it).
    FFMPEG_PATH: z.string().min(1).default("ffmpeg"),
    // Its probe (installed with ffmpeg): reads an upload before it is converted.
    FFPROBE_PATH: z.string().min(1).default("ffprobe"),
    // The media re-encode queue (docs/scaling-messaging.md), hosted by the heavy
    // worker. `false` keeps it out so a dedicated server (`worker
    // media-normalize`) runs it alone; a lone `worker media-normalize` ignores it.
    MEDIA_NORMALIZE_IN_CORE: z.stringbool().default(true),
    // Re-encodes of uploaded images and videos: minutes of CPU each, so few at once.
    MEDIA_NORMALIZE_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(4)
      .default(1),
    // Posts AI limits (AI calls per minute and day, AI videos per day, video
    // length, scenes): defaults and bounds are in `@chatbotx.io/utils/post-ai-limits`,
    // shared with the builder; a value outside its bounds stops the worker at startup.
    ...postAiLimitsEnvShape,
    HEAVY_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(3).default(1),
    HEAVY_PROVIDER_MIN_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(0)
      .max(60_000)
      .default(250),
    HEAVY_JOB_WAIT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(5000)
      .max(9 * 60 * 1000)
      .default(120_000),
    HEAVY_MAX_FILE_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(100 * 1024 * 1024)
      .default(50 * 1024 * 1024),
    HEAVY_MAX_AUDIO_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(100 * 1024 * 1024)
      .default(25 * 1024 * 1024),
    // Muse needs its own cap: a 10-minute 24 kHz mono WAV (~28.8 MB) is over
    // HEAVY_MAX_AUDIO_BYTES. Bounded by the client's 32 MiB request limit
    // minus multipart overhead (`MUSE_TRANSCRIBE_MAX_REQUEST_BYTES` and
    // `MUSE_TRANSCRIBE_MULTIPART_OVERHEAD_BYTES` in @chatbotx.io/ai/server).
    MUSE_TRANSCRIBE_MAX_AUDIO_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(32 * 1024 * 1024 - 64 * 1024)
      .default(32 * 1024 * 1024 - 64 * 1024),
    // One Muse Speech to Text attempt (download + upload + transcription).
    // Also sizes the step's completion deadline and the worker locks.
    MUSE_TRANSCRIBE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(5000)
      .max(9 * 60 * 1000)
      .default(9 * 60 * 1000),
    HEAVY_MAX_IMAGE_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(25 * 1024 * 1024)
      .default(10 * 1024 * 1024),
    HEAVY_MAX_EXTRACTED_TEXT_CHARS: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000_000)
      .default(5_000_000),
    HEAVY_MAX_CHUNKS_PER_FILE: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(5000),
    // Bounds each chat-job wait (awaitChatJob). Capped below the integration
    // worker lockDuration (10 min) so a wait can never outlive the job lock —
    // otherwise BullMQ would treat the job as stalled and reprocess it (double
    // send). Validated so a bad value can't become NaN (= wait forever).
    CHAT_JOB_WAIT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(9 * 60 * 1000)
      .default(120_000),
    NOTIFICATION_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(10),
    // Expo push access token. Only needed if Expo's "enhanced push security"
    // is enabled on the project; unauthenticated requests work otherwise.
    EXPO_ACCESS_TOKEN: z.string().optional(),
    // Kill switch — Expo needs no credential to send, so unlike FCM there is
    // no natural "unset = disabled" signal. Operators flip this explicitly.
    EXPO_PUSH_ENABLED: z.stringbool().default(true),

    // Rate-limits the opt-in call-transcription queue so a call
    // spike cannot burn the AI budget.
    CALL_TRANSCRIBE_PER_MIN: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(10),
    // Broadcast contact-info attribution: small and rate-limited, each run is
    // at most one bounded `Message` read.
    CONTACT_INFO_CAPTURE_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(2),
    CONTACT_INFO_CAPTURE_JOBS_PER_SECOND: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(20),
    // Ad attribution facts: each run reads a bounded slice of message history.
    ADS_ATTRIBUTION_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(4),
    ADS_ATTRIBUTION_JOBS_PER_SECOND: z.coerce
      .number()
      .int()
      .min(1)
      .max(2000)
      .default(100),
    // Ad inventory sync: provider reads paced by the admission layer; a few at once is enough.
    ADS_SYNC_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
    // Ad creates: vendor sends are paced by the ledger and the networks' own limits; a few at once is enough.
    ADS_CREATE_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
    PROFILE_SNAPSHOT_JOBS_PER_SECOND: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(10),
    // Personal Zalo (docs/zalo-personal.md). QR logins run as `low` jobs and
    // mostly wait on a person: at most this many per process hold a `low` slot
    // (LOW_WORKER_CONCURRENCY), the rest wait in the delayed set.
    ZALO_PERSONAL_QR_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(10),
    // How many accounts one worker process keeps a live Zalo socket for.
    // Each replica takes up to this many; add replicas past it.
    ZALO_PERSONAL_MAX_LISTENERS: z.coerce
      .number()
      .int()
      .min(0)
      .max(5000)
      .default(200),
    // Off: this process holds no Zalo socket (other replicas still can).
    ZALO_PERSONAL_LISTENER_ENABLED: z.stringbool().default(true),
    // Personal TikTok (docs/tiktok-personal.md). Each QR login holds a
    // headless Chrome for up to three minutes, so few run per process; the
    // rest wait in the delayed set.
    TIKTOK_PERSONAL_QR_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(3),
    // How many accounts one worker process keeps a live TikTok socket for.
    TIKTOK_PERSONAL_MAX_LISTENERS: z.coerce
      .number()
      .int()
      .min(0)
      .max(5000)
      .default(200),
    // Off: this process holds no TikTok socket (other replicas still can).
    TIKTOK_PERSONAL_LISTENER_ENABLED: z.stringbool().default(true),
    // Temporary-file deliveries (today: knowledge files to Meta's agent): each streams up to 100 MB for up
    // to 10 minutes, so few run at once per process; the per-minute limit is
    // global (BullMQ keeps it in Redis, across every worker process).
    TEMPORARY_FILE_DELIVERY_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .default(2),
    TEMPORARY_FILE_DELIVERY_MAX_PER_MINUTE: z.coerce
      .number()
      .int()
      .min(1)
      .max(600)
      .default(30),
  },
  runtimeEnv: process.env,
  skipValidation: process.env.SKIP_ENV_CHECK === "true",
})

if (process.env.SKIP_ENV_CHECK !== "true") {
  // The bounds of each Posts AI limit are checked above; this checks the pair of
  // video limits together (scenes against seconds) and stops the worker if not.
  postAiLimits()
  // The connect timeout is part of the total one, so a larger value could never take effect.
  if (
    env.WEBHOOK_DELIVERY_CONNECT_TIMEOUT_MS > env.WEBHOOK_DELIVERY_TIMEOUT_MS
  ) {
    throw new Error(
      "WEBHOOK_DELIVERY_CONNECT_TIMEOUT_MS must not exceed WEBHOOK_DELIVERY_TIMEOUT_MS",
    )
  }
}
