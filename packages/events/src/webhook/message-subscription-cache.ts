import type { WebhookMessageEvent } from "@chatbotx.io/database/partials"
import { getRedisConnection } from "@chatbotx.io/worker-config"
import { LRUCache } from "lru-cache"
import { logger } from "../logger"

/** One webhook's subscription to one message event. `inboxScope: "all"` has no ids and matches inboxes connected later. */
export type MessageSubscription = {
  inboxIds: ReadonlySet<string>
  inboxScope: "all" | "selected"
  webhookId: string
}

/** `event -> subscriptions`, precomputed so the hot path is a map lookup. */
export type MessageSubscriptionsByEvent = Partial<
  Record<WebhookMessageEvent, MessageSubscription[]>
>

type WireSubscriptions = Partial<
  Record<
    WebhookMessageEvent,
    Array<Omit<MessageSubscription, "inboxIds"> & { inboxIds: string[] }>
  >
>

const MESSAGE_SUBSCRIPTION_TTL_MS = 60_000
/** Workspaces kept in process memory; the least recently used are evicted first. */
const MAX_WORKSPACES = 10_000
/** Weight bound: one unit per webhook subscription and per selected inbox id, so a few huge workspaces cannot fill the heap. */
const MAX_WEIGHT = 500_000
const REDIS_TIMEOUT_MS = 150
const REDIS_KEY_PREFIX = "webhook:message-subscriptions:v1:"
/** Per-workspace counter, bumped by every invalidation; outlives the data key's TTL by a wide margin. */
const GENERATION_KEY_PREFIX = "webhook:message-subscriptions:gen:v1:"
const GENERATION_TTL_MS = 86_400_000
/** Pub/sub channel carrying the workspaceId of every invalidation, so each process drops its in-memory copy at once. */
const INVALIDATION_CHANNEL = "webhook:message-subscriptions:invalidate:v1"

/** Writes the data key only if the generation is still the one read before loading (missing counts as "0"). */
const SET_IF_GENERATION_LUA = `
local current = redis.call('GET', KEYS[2]) or '0'
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'PX', tonumber(ARGV[3]))
return 1
`

type RedisClient = ReturnType<typeof getRedisConnection>

type GenerationGuardedClient = RedisClient & {
  setMessageSubscriptionsIfGeneration: (
    dataKey: string,
    generationKey: string,
    generation: string,
    payload: string,
    ttlMs: string,
  ) => Promise<number>
}

const clientsWithGenerationGuard = new WeakSet<RedisClient>()

const hotRedis = (): GenerationGuardedClient => {
  const client = getRedisConnection("hot")
  if (!clientsWithGenerationGuard.has(client)) {
    client.defineCommand("setMessageSubscriptionsIfGeneration", {
      numberOfKeys: 2,
      lua: SET_IF_GENERATION_LUA,
    })
    clientsWithGenerationGuard.add(client)
  }
  return client as GenerationGuardedClient
}

const weightOf = (byEvent: MessageSubscriptionsByEvent): number =>
  1 +
  Object.values(byEvent).reduce(
    (sum, subscriptions) =>
      sum +
      subscriptions.reduce((inner, sub) => inner + 1 + sub.inboxIds.size, 0),
    0,
  )

const toWire = (byEvent: MessageSubscriptionsByEvent): WireSubscriptions =>
  Object.fromEntries(
    Object.entries(byEvent).map(([event, subscriptions]) => [
      event,
      subscriptions.map((sub) => ({ ...sub, inboxIds: [...sub.inboxIds] })),
    ]),
  )

const fromWire = (wire: WireSubscriptions): MessageSubscriptionsByEvent =>
  Object.fromEntries(
    Object.entries(wire).map(([event, subscriptions]) => [
      event,
      subscriptions.map((sub) => ({
        ...sub,
        inboxIds: new Set(sub.inboxIds),
      })),
    ]),
  )

const withTimeout = async <T>(run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Redis call timed out")),
      REDIS_TIMEOUT_MS,
    )
  })
  const call = run()
  call.catch(() => undefined)
  try {
    return await Promise.race([call, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Per-workspace subscription set of the message events: in-process (bounded
 * LRU, 60s TTL) over Redis (60s TTL) over the database `load`. Only the small
 * subscription set is cached, never message data, and an empty set is cached
 * too (most workspaces have no subscriber). A Redis failure falls back to the
 * database: it is never read as "no subscriber".
 *
 * Staleness: `invalidate` clears this process and Redis, and publishes the
 * workspaceId on a Redis pub/sub channel that every process (the worker, which
 * records the events, included) listens to from its first `get` and evicts
 * that workspace on. The 60s TTL is only the safety net for a process whose
 * subscriber connection was down (it also clears its memory on reconnect). A
 * load that was invalidated while running (here or in another process) is not
 * stored: every invalidation bumps a per-workspace generation in Redis, and a
 * fill writes the data key only if the generation is still the one it read
 * before loading.
 */
export class MessageSubscriptionCache {
  private readonly memory = new LRUCache<string, MessageSubscriptionsByEvent>({
    max: MAX_WORKSPACES,
    maxSize: MAX_WEIGHT,
    sizeCalculation: weightOf,
    ttl: MESSAGE_SUBSCRIPTION_TTL_MS,
  })
  private readonly flights = new Map<
    string,
    Promise<MessageSubscriptionsByEvent>
  >()

  private readonly load: (
    workspaceId: string,
  ) => Promise<MessageSubscriptionsByEvent>

  private subscriber: RedisClient | undefined

  constructor(
    load: (workspaceId: string) => Promise<MessageSubscriptionsByEvent>,
  ) {
    this.load = load
  }

  /** Evicts a workspace and drops its in-flight fill, so a load that started before the change is not stored. */
  private evict(workspaceId: string): void {
    this.memory.delete(workspaceId)
    this.flights.delete(workspaceId)
  }

  /**
   * Starts listening for other processes' invalidations, once. A subscriber
   * needs its own connection (a subscribed client cannot run other commands).
   * It never throws into the hot path: on any failure the TTL bounds staleness.
   */
  private ensureSubscribed(): void {
    if (this.subscriber) {
      return
    }
    try {
      const subscriber = getRedisConnection("hot").duplicate()
      this.subscriber = subscriber
      subscriber.on("message", (_channel: string, workspaceId: string) => {
        this.evict(workspaceId)
      })
      // Invalidations published while the connection was down are lost: start over.
      subscriber.on("ready", () => {
        this.memory.clear()
        this.flights.clear()
      })
      subscriber.on("error", (err: Error) => {
        logger.warn(
          { err },
          "Message subscription cache invalidation subscriber error",
        )
      })
      subscriber.subscribe(INVALIDATION_CHANNEL).catch((err: unknown) => {
        logger.warn(
          { err },
          "Message subscription cache could not subscribe to invalidations; relying on the TTL",
        )
      })
    } catch (err) {
      logger.warn(
        { err },
        "Message subscription cache could not start its invalidation subscriber; relying on the TTL",
      )
    }
  }

  async get(workspaceId: string): Promise<MessageSubscriptionsByEvent> {
    this.ensureSubscribed()
    const cached = this.memory.get(workspaceId)
    if (cached) {
      return cached
    }
    const running = this.flights.get(workspaceId)
    if (running) {
      return await running
    }
    const flight: Promise<MessageSubscriptionsByEvent> = this.fill(
      workspaceId,
      () => this.flights.get(workspaceId) === flight,
    ).finally(() => {
      if (this.flights.get(workspaceId) === flight) {
        this.flights.delete(workspaceId)
      }
    })
    this.flights.set(workspaceId, flight)
    return await flight
  }

  async invalidate(workspaceId: string): Promise<void> {
    this.evict(workspaceId)
    try {
      await withTimeout(
        async () =>
          await hotRedis()
            .multi()
            .incr(GENERATION_KEY_PREFIX + workspaceId)
            .pexpire(GENERATION_KEY_PREFIX + workspaceId, GENERATION_TTL_MS)
            .del(REDIS_KEY_PREFIX + workspaceId)
            .publish(INVALIDATION_CHANNEL, workspaceId)
            .exec(),
      )
    } catch (err) {
      // The 60s Redis TTL bounds how long a copy that could not be deleted survives.
      logger.warn(
        { err, workspaceId },
        "Message subscription cache invalidation failed in Redis",
      )
    }
  }

  private async fill(
    workspaceId: string,
    isCurrent: () => boolean,
  ): Promise<MessageSubscriptionsByEvent> {
    const fromRedis = await this.readRedis(workspaceId)
    if (fromRedis) {
      if (isCurrent()) {
        this.memory.set(workspaceId, fromRedis)
      }
      return fromRedis
    }
    const generation = await this.readGeneration(workspaceId)
    const loaded = await this.load(workspaceId)
    if (isCurrent()) {
      this.memory.set(workspaceId, loaded)
      if (generation !== undefined) {
        await this.writeRedis(workspaceId, generation, loaded)
      }
    }
    return loaded
  }

  private async readRedis(
    workspaceId: string,
  ): Promise<MessageSubscriptionsByEvent | undefined> {
    try {
      const raw = await withTimeout(
        async () =>
          await getRedisConnection("hot").get(REDIS_KEY_PREFIX + workspaceId),
      )
      return raw === null
        ? undefined
        : fromWire(JSON.parse(raw) as WireSubscriptions)
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "Message subscription cache read failed, loading from the database",
      )
      return
    }
  }

  /** `undefined` when Redis cannot say: the loaded value is then not written to Redis. */
  private async readGeneration(
    workspaceId: string,
  ): Promise<string | undefined> {
    try {
      return (
        (await withTimeout(
          async () =>
            await getRedisConnection("hot").get(
              GENERATION_KEY_PREFIX + workspaceId,
            ),
        )) ?? "0"
      )
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "Message subscription cache generation read failed in Redis",
      )
      return
    }
  }

  private async writeRedis(
    workspaceId: string,
    generation: string,
    byEvent: MessageSubscriptionsByEvent,
  ): Promise<void> {
    try {
      await withTimeout(
        async () =>
          await hotRedis().setMessageSubscriptionsIfGeneration(
            REDIS_KEY_PREFIX + workspaceId,
            GENERATION_KEY_PREFIX + workspaceId,
            generation,
            JSON.stringify(toWire(byEvent)),
            String(MESSAGE_SUBSCRIPTION_TTL_MS),
          ),
      )
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "Message subscription cache write failed in Redis",
      )
    }
  }
}
