/**
 * Manual load test of the outbound message webhook hot path (not part of any
 * test run): the subscription cache (miss and hit), the recording transaction,
 * the `addBulk` wake-up enqueue, the queue depth, the sweeper's
 * listDue + claim + settle batch, and the expiry batch. Every stage runs the
 * real code (`messageSubscriptionCache`, `webhookDeliveryService`,
 * `enqueueWebhookDeliveries`) and logs count, total ms, p50/p95/p99 latency
 * and rows/s through the pino logger.
 *
 *   pnpm --filter worker perf:webhook-delivery
 *   EVENTS=5000 CONCURRENCY=32 WEBHOOKS=3 pnpm --filter worker perf:webhook-delivery
 *
 * Point it at a disposable, migrated database and Redis, and run no consumer
 * of the `low` queue meanwhile (it would drain the jobs this
 * script measures). It seeds its own user, workspace and webhooks, and removes
 * them, their `WebhookDelivery` rows and the jobs it queued at the end, also on
 * failure. Seeding uses the database directly, as the integration tests do;
 * the measured stages go through the services only.
 *
 * Environment:
 *   EVENTS            message events to record (default 20000)
 *   WEBHOOKS          webhooks subscribed to every event (default 3)
 *   CONCURRENCY       events recorded in parallel (default 32)
 *   ENQUEUE_BATCH     deliveries per `addBulk` call (default 500)
 *   SWEEP_LIMIT       rows per `listDue` page (default 500)
 *   CACHE_MISS_SAMPLES  cold cache lookups (default 200)
 *
 *   PERF_ALLOW_GLOBAL_EXPIRY  set to 1 to run the expiry stage (off by default)
 *
 * The expiry stage runs the global `expireStale` with a clock hours ahead, which
 * fails EVERY live delivery row in the database, not only this script's. A
 * check for other live rows would race with new deliveries, so the stage is
 * skipped unless PERF_ALLOW_GLOBAL_EXPIRY=1, and that must only be set on a
 * disposable database nobody else writes to.
 */
import { performance } from "node:perf_hooks"
import "@chatbotx.io/business/audit"
import {
  messageSubscriptionCache,
  subscribedWebhookIds,
  webhookDeliveryService,
  webhookService,
} from "@chatbotx.io/business"
import { db, eq, sql } from "@chatbotx.io/database/client"
import type { WebhookDeliveryScope } from "@chatbotx.io/database/repositories"
import {
  userModel,
  webhookDeliveryModel,
  webhookModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { getChildLogger } from "@chatbotx.io/logger"
import { createId } from "@chatbotx.io/utils"
import {
  enqueueWebhookDeliveries,
  webhookDeliveryQueue,
} from "@chatbotx.io/worker-config"

const log = getChildLogger("webhook-delivery-perf")

const readPositiveInt = (name: string, fallback: number): number => {
  const raw = process.env[name]
  const value = raw === undefined ? fallback : Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`)
  }
  return value
}

const EVENTS = readPositiveInt("EVENTS", 20_000)
const WEBHOOKS = readPositiveInt("WEBHOOKS", 3)
const CONCURRENCY = readPositiveInt("CONCURRENCY", 32)
const ENQUEUE_BATCH = readPositiveInt("ENQUEUE_BATCH", 500)
const SWEEP_LIMIT = readPositiveInt("SWEEP_LIMIT", 500)
const CACHE_MISS_SAMPLES = readPositiveInt("CACHE_MISS_SAMPLES", 200)

const LEASE_SECONDS = 60
/** Share of the recorded rows the sweeper stage delivers; the rest is left live for the expiry stage. */
const SETTLE_SHARE = 0.7
const EXPIRY_AGE_MS = 6 * 60 * 60 * 1000
const EXPIRY_LIMIT = 1000
const REMOVE_JOB_CONCURRENCY = 50
const WEBHOOK_URL = "https://example.com/outbound-webhook-perf"

type Sample = { durationMs: number; rows: number }

const percentile = (sortedMs: number[], fraction: number): number =>
  sortedMs[
    Math.min(sortedMs.length - 1, Math.ceil(fraction * sortedMs.length) - 1)
  ] ?? 0

const round = (value: number): number => Math.round(value * 100) / 100

/** Logs one stage: `count` operations, their latency percentiles and the throughput of `rows`. */
const report = (stage: string, samples: Sample[], wallMs: number): void => {
  const sorted = samples
    .map((sample) => sample.durationMs)
    .sort((a, b) => a - b)
  const rows = samples.reduce((sum, sample) => sum + sample.rows, 0)
  log.info(
    {
      stage,
      count: samples.length,
      rows,
      totalMs: round(wallMs),
      p50Ms: round(percentile(sorted, 0.5)),
      p95Ms: round(percentile(sorted, 0.95)),
      p99Ms: round(percentile(sorted, 0.99)),
      rowsPerSecond: wallMs > 0 ? Math.round((rows / wallMs) * 1000) : 0,
    },
    `[webhookDeliveryPerf] ${stage}`,
  )
}

/** Runs `operation` over `items` with at most `concurrency` in flight; `operation` returns the rows it handled. */
const runBounded = async <T>(
  items: readonly T[],
  concurrency: number,
  operation: (item: T) => Promise<number>,
): Promise<{ samples: Sample[]; wallMs: number }> => {
  const samples: Sample[] = []
  let next = 0
  const started = performance.now()
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++]
      const operationStarted = performance.now()
      const rows = await operation(item)
      samples.push({ durationMs: performance.now() - operationStarted, rows })
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, lane),
  )
  return { samples, wallMs: performance.now() - started }
}

const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

const jobIdOf = (delivery: WebhookDeliveryScope): string =>
  `webhook-delivery-${delivery.id}-0`

/** Ids are chosen before any insert, so cleanup knows them even when seeding fails halfway. */
type Seed = { userId: string; workspaceId: string }

const seed = async ({ userId, workspaceId }: Seed): Promise<void> => {
  await db.insert(userModel).values({
    id: userId,
    email: `webhook-perf-${userId}@example.test`,
    name: "Webhook perf",
  })
  await db.insert(workspaceModel).values({
    id: workspaceId,
    name: `webhook-perf-${workspaceId}`,
    ownerId: userId,
  })
  await db.insert(workspaceMemberModel).values({
    id: createId(),
    workspaceId,
    userId,
    role: "owner",
  })
  for (let index = 0; index < WEBHOOKS; index++) {
    await webhookService.register({
      workspaceId,
      name: `perf-${index}`,
      url: WEBHOOK_URL,
      conditions: [
        {
          type: "messages",
          value: {
            events: ["received", "read"],
            inboxScope: "all",
            inboxIds: [],
          },
        },
      ],
    })
  }
}

/** Each step runs even when an earlier one failed, so a partial seed is still removed. */
const cleanup = async (
  { userId, workspaceId }: Seed,
  queued: WebhookDeliveryScope[],
): Promise<void> => {
  const step = async (
    name: string,
    run: () => Promise<unknown>,
  ): Promise<void> => {
    try {
      await run()
    } catch (err) {
      log.error(
        { err, step: name },
        "[webhookDeliveryPerf] cleanup step failed",
      )
    }
  }
  await step("remove queued jobs", async () => {
    await runBounded(queued, REMOVE_JOB_CONCURRENCY, async (delivery) => {
      await webhookDeliveryQueue.remove(jobIdOf(delivery))
      return 1
    })
  })
  await step("delete webhooks", async () => {
    const webhooks = await db
      .select({ id: webhookModel.id })
      .from(webhookModel)
      .where(eq(webhookModel.workspaceId, workspaceId))
    if (webhooks.length > 0) {
      await webhookService.deleteMany({
        workspaceId,
        ids: webhooks.map((webhook) => webhook.id),
      })
    }
  })
  await step("delete deliveries", async () => {
    await db
      .delete(webhookDeliveryModel)
      .where(eq(webhookDeliveryModel.workspaceId, workspaceId))
  })
  await step("delete workspace", async () => {
    await db
      .delete(workspaceMemberModel)
      .where(eq(workspaceMemberModel.workspaceId, workspaceId))
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, userId))
  })
  const [left] = await db
    .select({ rows: sql<number>`count(*)::int` })
    .from(webhookDeliveryModel)
    .where(eq(webhookDeliveryModel.workspaceId, workspaceId))
  log.info(
    { workspaceId, deliveryRowsLeft: left?.rows },
    "[webhookDeliveryPerf] cleanup done",
  )
}

const measureCache = async (workspaceId: string): Promise<void> => {
  // Time only the lookup after each invalidation: a cold read of Redis and Postgres.
  const missSamples: Sample[] = []
  const missStarted = performance.now()
  for (let index = 0; index < CACHE_MISS_SAMPLES; index++) {
    await messageSubscriptionCache.invalidate(workspaceId)
    const started = performance.now()
    await messageSubscriptionCache.get(workspaceId)
    missSamples.push({ durationMs: performance.now() - started, rows: 1 })
  }
  report(
    "cache miss (get after invalidate)",
    missSamples,
    performance.now() - missStarted,
  )

  const hitSamples: Sample[] = []
  await messageSubscriptionCache.get(workspaceId)
  const hitStarted = performance.now()
  for (let index = 0; index < Math.min(EVENTS, 20_000); index++) {
    const started = performance.now()
    const byEvent = await messageSubscriptionCache.get(workspaceId)
    subscribedWebhookIds(byEvent, "received", "1")
    hitSamples.push({ durationMs: performance.now() - started, rows: 1 })
  }
  report("cache hit (get + match)", hitSamples, performance.now() - hitStarted)
}

const recordEvents = async (
  workspaceId: string,
): Promise<WebhookDeliveryScope[]> => {
  const recorded: WebhookDeliveryScope[] = []
  const inboxId = createId()
  const { samples, wallMs } = await runBounded(
    Array.from({ length: EVENTS }, () => createId()),
    CONCURRENCY,
    async (messageId) => {
      const deliveries = await webhookDeliveryService.recordMessageEvent({
        event: "received",
        workspaceId,
        inboxId,
        contactId: createId(),
        conversationId: createId(),
        channelType: "webchat",
        occurredAt: new Date(),
        message: {
          id: messageId,
          attachments: [],
          contentAttributes: null,
          contentType: "text",
          text: "perf message",
        },
      })
      recorded.push(...deliveries)
      return deliveries.length
    },
  )
  report(`record transaction (${CONCURRENCY} parallel)`, samples, wallMs)
  return recorded
}

const enqueue = async (deliveries: WebhookDeliveryScope[]): Promise<void> => {
  const before = await webhookDeliveryQueue.getJobCounts()
  const { samples, wallMs } = await runBounded(
    chunk(deliveries, ENQUEUE_BATCH),
    1,
    async (batch) => {
      await enqueueWebhookDeliveries(batch)
      return batch.length
    },
  )
  report(`addBulk enqueue (${ENQUEUE_BATCH} per call)`, samples, wallMs)

  const started = performance.now()
  const after = await webhookDeliveryQueue.getJobCounts()
  log.info(
    {
      stage: "queue depth after enqueue",
      getJobCountsMs: round(performance.now() - started),
      note: "counts cover every job on the low queue, not only these deliveries",
      before,
      after,
      enqueued: deliveries.length,
    },
    "[webhookDeliveryPerf] queue depth after enqueue",
  )
}

/** The sweeper's pass: list a page of due rows, claim and settle the ones of this workspace, until the share is done. */
const sweep = async (workspaceId: string, total: number): Promise<void> => {
  const target = Math.floor(total * SETTLE_SHARE)
  const listSamples: Sample[] = []
  const claimSamples: Sample[] = []
  const settleSamples: Sample[] = []
  let settled = 0
  const started = performance.now()
  while (settled < target) {
    const listStarted = performance.now()
    const { rows: due } = await webhookDeliveryService.listDue(SWEEP_LIMIT)
    listSamples.push({
      durationMs: performance.now() - listStarted,
      rows: due.length,
    })
    const mine = due
      .filter((delivery) => delivery.workspaceId === workspaceId)
      .slice(0, target - settled)
    if (mine.length === 0) {
      log.warn(
        { listed: due.length, settled, target },
        "[webhookDeliveryPerf] a due page held none of this workspace's rows; stopping the sweep",
      )
      break
    }
    await runBounded(mine, CONCURRENCY, async (delivery) => {
      const claimToken = createId()
      const claimStarted = performance.now()
      const claimed = await webhookDeliveryService.claim({
        ...delivery,
        claimToken,
        leaseSeconds: LEASE_SECONDS,
      })
      claimSamples.push({
        durationMs: performance.now() - claimStarted,
        rows: claimed ? 1 : 0,
      })
      if (!claimed) {
        return 0
      }
      const settleStarted = performance.now()
      const isOwned = await webhookDeliveryService.settle({
        ...delivery,
        claimToken,
        settlement: { outcome: "succeeded", lastResponseStatus: 200 },
      })
      settleSamples.push({
        durationMs: performance.now() - settleStarted,
        rows: isOwned ? 1 : 0,
      })
      settled += isOwned ? 1 : 0
      return 1
    })
  }
  const wallMs = performance.now() - started
  report(`sweeper listDue (page of ${SWEEP_LIMIT})`, listSamples, wallMs)
  report("sweeper claim", claimSamples, wallMs)
  report("sweeper settle", settleSamples, wallMs)
}

const expire = async (): Promise<void> => {
  if (process.env.PERF_ALLOW_GLOBAL_EXPIRY !== "1") {
    log.warn(
      "[webhookDeliveryPerf] expiry stage skipped: it fails every live row in the database; set PERF_ALLOW_GLOBAL_EXPIRY=1 only on a disposable database",
    )
    return
  }
  // A clock past the rows' age makes the seeded live rows count as stale.
  const now = new Date(Date.now() + EXPIRY_AGE_MS + 60_000)
  const samples: Sample[] = []
  const started = performance.now()
  for (;;) {
    const batchStarted = performance.now()
    const expired = await webhookDeliveryService.expireStale(EXPIRY_LIMIT, now)
    samples.push({
      durationMs: performance.now() - batchStarted,
      rows: expired,
    })
    if (expired === 0) {
      break
    }
  }
  report(
    `expireStale (batch of ${EXPIRY_LIMIT})`,
    samples,
    performance.now() - started,
  )
}

const main = async (): Promise<void> => {
  log.info(
    {
      EVENTS,
      WEBHOOKS,
      CONCURRENCY,
      ENQUEUE_BATCH,
      SWEEP_LIMIT,
      CACHE_MISS_SAMPLES,
    },
    "[webhookDeliveryPerf] start",
  )
  const seeded: Seed = { userId: createId(), workspaceId: createId() }
  let recorded: WebhookDeliveryScope[] = []
  try {
    await seed(seeded)
    await measureCache(seeded.workspaceId)
    recorded = await recordEvents(seeded.workspaceId)
    await enqueue(recorded)
    await sweep(seeded.workspaceId, recorded.length)
    await expire()
  } finally {
    await cleanup(seeded, recorded)
  }
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    log.error({ err }, "[webhookDeliveryPerf] failed")
    process.exit(1)
  })
