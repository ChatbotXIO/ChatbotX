import { createRedisConnection } from "@chatbotx.io/redis"
import type { default as IORedis, RedisOptions } from "ioredis"
import { keys } from "../keys"
import type { QueueName } from "./types"

const connectionsByGroup: Record<QueueGroup, IORedis | null> = {
  hot: null,
  bulk: null,
}
const env = keys()

/**
 * True when no Redis is reachable and module-scope consumers must not dial:
 * `next build` collecting page data, and vitest (setup-env points REDIS_URL at
 * the non-routable 127.0.0.1:1, and an eager client would retry forever).
 */
export function isNoRedisEnv(): boolean {
  return (
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.VITEST === "true"
  )
}

export type QueueGroup = "hot" | "bulk"

export const queueGroupByName: Record<QueueName, QueueGroup> = {
  integration: "hot",
  chat: "hot",
  aiAgent: "bulk",
  heavy: "bulk",
  schedule: "bulk",
  trigger: "bulk",
  webhook: "bulk",
  default: "bulk",
  // Uses sequenceConnections directly.
  sequenceScheduler: "hot",
  // Has no Queue or Worker.
  broadcast: "hot",
  quota: "bulk",
  notification: "hot",
  callTranscription: "hot",
  whatsappVoipSignaling: "hot",
  low: "hot",
  // Rate-limited background enrichment; must not compete with chat/integration.
  profileSnapshot: "bulk",
  // Leaderboard scoring: bursty (livestream comments) but never latency-critical.
  leaderboard: "bulk",
  // FB Marketing Messages campaign steps: long-running Meta sends, isolated
  // from the shared schedule queue so they never hold its slots.
  marketingMessage: "bulk",
  // Template install / sync / uninstall: long transactions, bursty on a
  // widely installed template's save, never latency-critical.
  template: "bulk",
  // Broadcast "left a phone/email" attribution: bounded, rate-limited, and the
  // statistic may be late, so it must never compete with chat/integration.
  contactInfoCapture: "bulk",
  // Ad attribution facts (conversation starts, phone numbers): reads message
  // history, never latency-critical, and a late fact only delays a statistic.
  adsAttribution: "bulk",
  // Ad inventory sync: provider reads paced by the cost model, never latency-critical.
  adsSync: "bulk",
  // A stored lead receipt waiting to be processed: the receipt row is the durable copy, the job only brings it forward.
  adsLeadIntake: "hot",
  // Ad creates (Stage 5): vendor sends and lookups paced by the ledger, never latency-critical.
  adsCreate: "bulk",
  // Composed posts published to social networks: one job per destination.
  postPublish: "bulk",
  // Channel comment exports: long reads that wait on the channel, never latency-critical.
  channelPostExport: "bulk",
  // Temporary-file deliveries: long streamed destination calls, rate limited, never latency-critical.
  temporaryFileDelivery: "bulk",
  // Outbound message webhook deliveries: I/O to customer endpoints, bursty
  // (a broadcast fans out one row per message), so they never queue behind the
  // receipts of `low`. Its own bulk connection keeps a backlog off the hot one.
  webhookDelivery: "bulk",
  // ffmpeg re-encodes of uploaded media: minutes of CPU, never latency-critical.
  mediaNormalize: "bulk",
  // AI images, videos and drafts for Posts: model calls and renders that run
  // for minutes, bursty, never latency-critical.
  postStudio: "bulk",
}

function resolveGroupUrl(group: QueueGroup): string {
  const queueUrl = env.REDIS_QUEUE_URL ?? env.REDIS_URL
  if (group === "bulk") {
    return env.REDIS_QUEUE_BULK_URL ?? queueUrl
  }
  return queueUrl
}

export function getRedisConnection(group: QueueGroup) {
  const existing = connectionsByGroup[group]
  if (existing) {
    return existing
  }

  const options: RedisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    // Module-scope consumers (event buses, queues) are evaluated while
    // `next build` collects page data with no Redis reachable, and under
    // vitest (setup-env points REDIS_URL at the non-routable 127.0.0.1:1);
    // lazyConnect keeps these from dialing in an infinite retry loop.
    lazyConnect: isNoRedisEnv(),
    retryStrategy: (times) => {
      const delay = Math.min(times * 50, 2000)
      return delay
    },
    reconnectOnError: (err) => {
      const targetError = "READONLY"
      if (err.message.includes(targetError)) {
        return true
      }
      return false
    },
  }

  const connection = createRedisConnection(resolveGroupUrl(group), options)
  connectionsByGroup[group] = connection

  return connection
}

export const getQueueConnection = (name: QueueName) =>
  getRedisConnection(queueGroupByName[name])

export const defaultJobOptions = {
  attempts: 2,
  backoff: {
    type: "exponential",
    delay: 5000,
  },
}

export const defaultWorkerOptions = {
  concurrency: 5,
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
}

// Queue is required Redis connection, so we need to provide a fake queue for the production build
export const fakeQueue = {
  add: () => Promise.resolve(""),
  addBulk: () => Promise.resolve(""),
  getJob: () => Promise.resolve(undefined),
  toKey: (type: string) => type,
  get client(): Promise<never> {
    return Promise.reject(new Error("No queue connection in this build"))
  },
  remove: () => Promise.resolve(0),
  getWaitingCount: () => Promise.resolve(0),
  getPrioritizedCount: () => Promise.resolve(0),
  getDelayedCount: () => Promise.resolve(0),
  getJobCounts: (..._types: string[]) =>
    Promise.resolve<Record<string, number>>({}),
}
