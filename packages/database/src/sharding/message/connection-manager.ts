import type { Pool } from "pg"
import type { DatabaseClient } from "../../client"
import { logger } from "../../logger"
import {
  type StatementTimeout,
  statementTimeoutToMs,
} from "../../statement-timeout"
import {
  createReadShardPool,
  createShardPool,
  envInt,
  isConnectionError,
  type ShardConfig,
  ShardUnreachableError,
  withShardRetry,
  workspaceShardIndex,
} from "../shared"
import {
  createMessageShardClient,
  type MessageShardDatabaseClient,
} from "./client"
import {
  MessageShardRegistry,
  type MessageShardTimeRangeInfo,
} from "./registry"

/** `promise`, or `onTimeout()`'s error once `timeout` has passed (the timer is always cleared); no timeout waits as long as the promise takes. */
const waitAtMost = <T>(
  promise: Promise<T>,
  timeout: StatementTimeout | undefined,
  onTimeout: () => Error,
): Promise<T> => {
  if (!timeout) {
    return promise
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), statementTimeoutToMs(timeout))
  })
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}

interface PoolEntry {
  client: MessageShardDatabaseClient
  lastUsed: Date
  pool: Pool
  readClient: MessageShardDatabaseClient | null
  readFailedAt: Date | null
  readPool: Pool | null
  readRetryPromise: Promise<void> | null
}

interface ActiveShardsCache {
  cachedAt: Date
  shards: ShardConfig[]
}

interface ReadableShardsCache {
  cachedAt: Date
  shards: ShardConfig[]
}

/** A readable message database: its registry record and its primary client. */
export interface ReadableShard {
  client: MessageShardDatabaseClient
  shard: ShardConfig
}

/** A registered database that could not be reached. */
export interface UnavailableShard {
  error: unknown
  shard: ShardConfig
}

interface ShardCountCache {
  cachedAt: Date
  count: number
}

const READ_REPLICAS_ENABLED: boolean = false

interface MessageShardConnectionManagerOptions {
  readReplicasEnabled?: boolean
}

export class MessageShardConnectionManager {
  // Sentinel id for the main DB when no external shards are configured.
  // getShardClient / withShardClientForRead bypass pool management for this id
  // and return the main DB client directly.
  static readonly MAIN_DB_SHARD_ID = "__main_db__"

  private readonly pools: Map<string, PoolEntry> = new Map()
  private activeShardsCache: ActiveShardsCache | null = null
  private readableShardsCache: ReadableShardsCache | null = null
  private shardCountCache: ShardCountCache | null = null
  private lastEvictedAt: Date | null = null
  /** One creation in flight per shard, so a cold burst builds one pool. */
  private readonly pendingEntries = new Map<string, Promise<PoolEntry>>()
  private readonly registry: MessageShardRegistry
  private readonly readReplicaRetryTtlMs: number
  private readonly readReplicasEnabled: boolean
  // Main DB cast to MessageShardDatabaseClient. Safe: ShardedMessageRepository
  // only queries messageModel + attachmentModel, which main DB now shares.
  private readonly mainDbShardClient: MessageShardDatabaseClient
  // Parsed from DATABASE_URL so registered archive shards pointing to the
  // same host/port/database bypass pool creation and reuse mainDbShardClient.
  private static readonly MAX_POOLS = 10
  private static readonly ACTIVE_SHARD_TTL_MS = 30_000

  constructor(
    mainDb: DatabaseClient,
    registry?: MessageShardRegistry,
    options: MessageShardConnectionManagerOptions = {},
  ) {
    this.registry = registry ?? new MessageShardRegistry(mainDb)
    this.mainDbShardClient = mainDb as unknown as MessageShardDatabaseClient
    this.readReplicaRetryTtlMs = envInt(
      "SHARD_READ_REPLICA_RETRY_TTL_MS",
      60_000,
    )
    this.readReplicasEnabled =
      options.readReplicasEnabled ?? READ_REPLICAS_ENABLED
  }

  private isMainDbShard(shard: ShardConfig): boolean {
    return shard.isMain === true
  }

  private getMainDbShardInfo(): MessageShardTimeRangeInfo {
    const shard = {
      id: MessageShardConnectionManager.MAIN_DB_SHARD_ID,
      name: "main",
      host: "",
      port: 5432,
      database: "",
      user: "",
      credentialRef: null,
      isActive: true,
      sslMode: null,
      shardKey: null,
      readHost: null,
      readPort: null,
    }
    return {
      id: MessageShardConnectionManager.MAIN_DB_SHARD_ID,
      shardId: MessageShardConnectionManager.MAIN_DB_SHARD_ID,
      startTime: new Date(0),
      endTime: null,
      shard,
    }
  }

  async isShardingEnabled(): Promise<boolean> {
    return (await this.registry.countActiveShards()) > 0
  }

  invalidateShardingCache(): void {
    this.activeShardsCache = null
    this.readableShardsCache = null
    this.shardCountCache = null
  }

  private async getCachedShardCount(): Promise<number> {
    if (this.shardCountCache) {
      const age = Date.now() - this.shardCountCache.cachedAt.getTime()
      if (age < MessageShardConnectionManager.ACTIVE_SHARD_TTL_MS) {
        return this.shardCountCache.count
      }
    }
    const count = await this.registry.countShards()
    this.shardCountCache = { count, cachedAt: new Date() }
    return count
  }

  private async getActiveShardsForWrite(): Promise<ShardConfig[]> {
    if (this.activeShardsCache) {
      const age = Date.now() - this.activeShardsCache.cachedAt.getTime()
      if (age < MessageShardConnectionManager.ACTIVE_SHARD_TTL_MS) {
        return this.activeShardsCache.shards
      }
      this.activeShardsCache = null
    }

    const activeShards = await this.registry.listActive()
    this.activeShardsCache = { shards: activeShards, cachedAt: new Date() }
    return activeShards
  }

  async getShardForWrite(
    workspaceId: string,
  ): Promise<MessageShardDatabaseClient> {
    const shards = await this.getActiveShardsForWrite()
    if (shards.length === 0) {
      return this.mainDbShardClient
    }
    const idx = workspaceShardIndex(workspaceId, shards.length)
    return this.getShardClient(shards[idx] ?? shards[0])
  }

  async getActiveShardForWrite(): Promise<MessageShardDatabaseClient> {
    const shards = await this.getActiveShardsForWrite()
    if (shards.length === 0) {
      return this.mainDbShardClient
    }
    return this.getShardClient(shards[0])
  }

  invalidateActiveShardCache(): void {
    this.activeShardsCache = null
    this.readableShardsCache = null
    this.shardCountCache = null
  }

  async getShardsForTimeRange(
    startTime: Date,
    endTime: Date,
  ): Promise<MessageShardTimeRangeInfo[]> {
    const shards = await this.registry.findShardsForTimeRange(
      startTime,
      endTime,
    )
    if (shards.length > 0) {
      return shards
    }
    // Fall back to main DB only when the MessageShard table has no records at all
    // (virgin state — sharding has never been configured).
    // Any record in MessageShard (even isMain=true, isActive=false after --init)
    // means sharding setup has started; falling back to main DB at that point
    // would silently read from the wrong location.
    const totalShards = await this.getCachedShardCount()
    return totalShards === 0 ? [this.getMainDbShardInfo()] : []
  }

  /**
   * The shard a workspace's writes land in, expressed as a time-range info that
   * spans ALL time. Writes route by workspace hash (getShardForWrite) and keep
   * the message's original createdAt, so historical/back-dated messages live in
   * this shard even though its registered time-range starts at activation. Reads
   * that select shards purely by time would miss them — callers union this shard
   * into the read set to guarantee the workspace's data is always reachable.
   */
  async getWriteShardInfo(
    workspaceId: string,
  ): Promise<MessageShardTimeRangeInfo | null> {
    const record = await this.registry.findShardForWrite(workspaceId)
    if (!record) {
      return this.getMainDbShardInfo()
    }
    return {
      id: `write:${record.id}`,
      shardId: record.id,
      startTime: new Date(0),
      endTime: null,
      shard: record,
    }
  }

  /** The registry list only: client health is never cached. */
  private async getRegisteredShardsForRead(
    statementTimeout?: StatementTimeout,
  ): Promise<ShardConfig[]> {
    if (this.readableShardsCache) {
      const age = Date.now() - this.readableShardsCache.cachedAt.getTime()
      if (age < MessageShardConnectionManager.ACTIVE_SHARD_TTL_MS) {
        return this.readableShardsCache.shards
      }
      this.readableShardsCache = null
    }
    const records = await this.registry.listAll(statementTimeout)
    const shards: ShardConfig[] =
      records.length === 0 ? [this.getMainDbShardInfo().shard] : records
    this.readableShardsCache = { shards, cachedAt: new Date() }
    return shards
  }

  /**
   * Every shard a row can live in: all registered shards (main included), or
   * the main DB alone while none is registered. One entry per physical
   * database (a main-DB record and the sentinel share one client), each with
   * its primary client. A shard that cannot be reached (client creation or
   * health check fails) is returned in `unavailable`, not skipped: a caller that
   * must find a row fails on it, one that tolerates a partial answer flags it.
   */
  async discoverReadableShards(statementTimeout?: StatementTimeout): Promise<{
    readable: ReadableShard[]
    unavailable: UnavailableShard[]
  }> {
    const shards = await withShardRetry(() =>
      this.getRegisteredShardsForRead(statementTimeout),
    )
    // Each database is retried on its own: one transient connection failure
    // must not make a healthy database look unavailable.
    const settled = await Promise.allSettled(
      shards.map((shard) =>
        withShardRetry(() => this.getShardClient(shard, statementTimeout)),
      ),
    )
    const readable: ReadableShard[] = []
    const unavailable: UnavailableShard[] = []
    const seenClients = new Set<MessageShardDatabaseClient>()
    for (const [index, shard] of shards.entries()) {
      const result = settled[index]
      if (result?.status === "fulfilled") {
        if (!seenClients.has(result.value)) {
          seenClients.add(result.value)
          readable.push({ client: result.value, shard })
        }
      } else {
        unavailable.push({ error: result?.reason, shard })
      }
    }
    return { readable, unavailable }
  }

  /**
   * Every database a batch of workspaces may read: the registered ones plus the
   * write shard of EACH workspace (a shard activated moments ago may not be in
   * the cached list yet), one entry per physical database. The write shards of
   * all the workspaces come from ONE registry read, so the cost does not grow
   * with the number of workspaces. A shard already reported by the registered
   * list, readable or unavailable, is never reported a second time. Every
   * registry read and every cold connection check runs under `statementTimeout`
   * when given.
   */
  async discoverReadableShardsForWorkspaces(
    workspaceIds: string[],
    statementTimeout?: StatementTimeout,
  ): Promise<{
    readable: ReadableShard[]
    unavailable: UnavailableShard[]
  }> {
    const discovered = await this.discoverReadableShards(statementTimeout)
    const writeShards = await withShardRetry(() =>
      this.registry.findShardsForWrite(workspaceIds, statementTimeout),
    )
    const readable = [...discovered.readable]
    const unavailable = [...discovered.unavailable]
    const seen = new Set(
      [...readable, ...unavailable].map(({ shard }) => shard.id),
    )
    for (const shard of writeShards.length > 0
      ? writeShards
      : [this.getMainDbShardInfo().shard]) {
      if (seen.has(shard.id)) {
        continue
      }
      seen.add(shard.id)
      try {
        const client = await withShardRetry(() =>
          this.getShardClient(shard, statementTimeout),
        )
        if (!readable.some((entry) => entry.client === client)) {
          readable.push({ client, shard })
        }
      } catch (error) {
        unavailable.push({ error, shard })
      }
    }
    return { readable, unavailable }
  }

  async getShardClient(
    shard: ShardConfig,
    statementTimeout?: StatementTimeout,
  ): Promise<MessageShardDatabaseClient> {
    if (
      shard.id === MessageShardConnectionManager.MAIN_DB_SHARD_ID ||
      this.isMainDbShard(shard)
    ) {
      return this.mainDbShardClient
    }
    return (await this.ensureEntry(shard, statementTimeout)).client
  }

  private async ensureEntry(
    shard: ShardConfig,
    statementTimeout?: StatementTimeout,
  ): Promise<PoolEntry> {
    const existing = this.pools.get(shard.id)
    if (existing) {
      existing.lastUsed = new Date()
      return existing
    }

    const pending = this.pendingEntries.get(shard.id)
    if (pending) {
      // The creation may have been started by a caller without a timeout: this
      // caller still gives up after its own.
      return await waitAtMost(
        pending,
        statementTimeout,
        () =>
          new ShardUnreachableError(
            `Shard ${shard.id} connection did not complete within ${statementTimeout}`,
          ),
      )
    }
    const creation = this.createEntry(shard, statementTimeout).finally(() => {
      this.pendingEntries.delete(shard.id)
    })
    this.pendingEntries.set(shard.id, creation)
    return await creation
  }

  private async createEntry(
    shard: ShardConfig,
    statementTimeout?: StatementTimeout,
  ): Promise<PoolEntry> {
    // Creations still in flight count: a cold discovery starts them together.
    if (this.pools.size + this.pendingEntries.size >= this.poolCapacity()) {
      this.evictLeastRecentlyUsed()
    }

    const pool = createShardPool(shard)
    await this.healthCheck(pool, shard.id, statementTimeout)

    const readPool = this.readReplicasEnabled
      ? createReadShardPool(shard)
      : null
    let readClient: MessageShardDatabaseClient | null = null
    let readFailedAt: Date | null = null
    if (readPool) {
      try {
        await this.healthCheck(readPool, `${shard.id}:read`, statementTimeout)
        readClient = createMessageShardClient(readPool)
      } catch (error) {
        logger.warn(
          { err: error, shardId: shard.id },
          "Read replica unhealthy, falling back to primary for reads",
        )
        readFailedAt = new Date()
        await readPool.end().catch((_e) => undefined)
      }
    }

    const entry: PoolEntry = {
      pool,
      client: createMessageShardClient(pool),
      readPool: readClient ? readPool : null,
      readClient,
      readFailedAt,
      readRetryPromise: null,
      lastUsed: new Date(),
    }
    this.pools.set(shard.id, entry)
    return entry
  }

  async withShardClientForRead<T>(
    shard: ShardConfig,
    fn: (client: MessageShardDatabaseClient) => Promise<T>,
  ): Promise<T> {
    if (
      shard.id === MessageShardConnectionManager.MAIN_DB_SHARD_ID ||
      this.isMainDbShard(shard)
    ) {
      return fn(this.mainDbShardClient)
    }

    const entry = await this.ensureEntry(shard)

    if (!this.readReplicasEnabled) {
      return fn(entry.client)
    }

    if (!entry.readClient && this.shouldRetryReadReplica(shard, entry)) {
      this.scheduleReadReplicaRetry(shard, entry)
    }

    const readClient = entry.readClient
    if (!readClient) {
      return fn(entry.client)
    }

    try {
      return await fn(readClient)
    } catch (error) {
      if (!isConnectionError(error)) {
        throw error
      }
      logger.warn(
        { err: error, shardId: shard.id },
        "Read replica query failed with connection error, retrying on primary",
      )
      this.markReadReplicaUnhealthy(shard.id)
      const retryEntry =
        this.pools.get(shard.id) === entry
          ? entry
          : await this.ensureEntry(shard)
      return fn(retryEntry.client)
    }
  }

  /** Reads from the writer, never a replica: callers need their own fresh writes. */
  async withShardClientForPrimary<T>(
    shard: ShardConfig,
    fn: (client: MessageShardDatabaseClient) => Promise<T>,
  ): Promise<T> {
    if (
      shard.id === MessageShardConnectionManager.MAIN_DB_SHARD_ID ||
      this.isMainDbShard(shard)
    ) {
      return await fn(this.mainDbShardClient)
    }
    const entry = await this.ensureEntry(shard)
    return await fn(entry.client)
  }

  markReadReplicaUnhealthy(shardId: string): void {
    const entry = this.pools.get(shardId)
    if (!entry?.readClient) {
      return
    }
    const readPool = entry.readPool
    entry.readClient = null
    entry.readPool = null
    entry.readFailedAt = new Date()
    readPool?.end().catch((_e) => undefined)
  }

  private shouldRetryReadReplica(
    shard: ShardConfig,
    entry: PoolEntry,
  ): boolean {
    if (!(this.readReplicasEnabled && shard.readHost) || entry.readClient) {
      return false
    }

    if (!entry.readFailedAt) {
      return true
    }

    const elapsedMs = Date.now() - entry.readFailedAt.getTime()
    return elapsedMs >= this.readReplicaRetryTtlMs
  }

  private scheduleReadReplicaRetry(shard: ShardConfig, entry: PoolEntry): void {
    if (entry.readRetryPromise) {
      return
    }

    // .catch is mandatory: nothing awaits this promise. connectReadReplica
    // catches expected failures internally, but this remains the final guard
    // against future unexpected throws becoming unhandled rejections.
    entry.readRetryPromise = this.connectReadReplica(shard, entry)
      .catch((error) => {
        logger.warn(
          { err: error, shardId: shard.id },
          "Unexpected error during read replica reconnect",
        )
      })
      .finally(() => {
        entry.readRetryPromise = null
      })
  }

  private async connectReadReplica(
    shard: ShardConfig,
    entry: PoolEntry,
  ): Promise<void> {
    let readPool: Pool | null = null
    try {
      if (!this.readReplicasEnabled) {
        return
      }
      readPool = createReadShardPool(shard)
      if (!readPool) {
        return
      }
      await this.healthCheck(readPool, `${shard.id}:read`)
      if (this.pools.get(shard.id) !== entry) {
        await readPool.end().catch((_e) => undefined)
        return
      }
      entry.readPool = readPool
      entry.readClient = createMessageShardClient(readPool)
      entry.readFailedAt = null
      logger.info({ shardId: shard.id }, "Read replica recovered")
    } catch (error) {
      entry.readFailedAt = new Date()
      logger.warn(
        { err: error, shardId: shard.id },
        "Read replica still unhealthy, continuing primary fallback for reads",
      )
      await readPool?.end().catch((_e) => undefined)
    }
  }

  /**
   * `SELECT 1` on a freshly opened pool. With a `statementTimeout` the query is
   * given the standard pg client-side `query_timeout`, so a database that
   * accepts the connection but never answers fails the check instead of
   * hanging the caller.
   */
  private async healthCheck(
    pool: Pool,
    shardId: string,
    statementTimeout?: StatementTimeout,
  ): Promise<void> {
    try {
      // The background replica recovery has no caller, so no timeout: it keeps
      // the plain query.
      if (statementTimeout) {
        // `query_timeout` is a pg query option its typings omit.
        const withTimeout = {
          text: "SELECT 1",
          query_timeout: statementTimeoutToMs(statementTimeout),
        }
        await pool.query(withTimeout)
      } else {
        await pool.query("SELECT 1")
      }
    } catch (error) {
      await pool.end().catch((_e) => undefined)
      throw new ShardUnreachableError(`Shard ${shardId} health check failed`, {
        cause: error,
      })
    }
  }

  async shutdown(): Promise<void> {
    const closePromises: Promise<void>[] = []

    for (const [shardId, entry] of this.pools) {
      closePromises.push(
        entry.pool.end().catch((error) => {
          logger.error({ shardId, err: error }, "Error closing pool for shard")
        }),
      )
      if (entry.readPool) {
        closePromises.push(
          entry.readPool.end().catch((error) => {
            logger.error(
              { shardId, err: error },
              "Error closing read pool for shard",
            )
          }),
        )
      }
    }

    await Promise.all(closePromises)
    this.pools.clear()
    this.activeShardsCache = null
  }

  getPoolStats(): {
    totalPools: number
    maxPools: number
    lastEvictedAt: Date | null
    pools: Array<{
      shardId: string
      lastUsed: Date
      totalCount: number
      idleCount: number
      waitingCount: number
      hasReadReplica: boolean
    }>
  } {
    const poolDetails = Array.from(this.pools.entries()).map(
      ([shardId, entry]) => ({
        shardId,
        lastUsed: entry.lastUsed,
        totalCount: entry.pool.totalCount,
        idleCount: entry.pool.idleCount,
        waitingCount: entry.pool.waitingCount,
        hasReadReplica: entry.readClient !== null,
      }),
    )

    return {
      totalPools: this.pools.size,
      maxPools: MessageShardConnectionManager.MAX_POOLS,
      lastEvictedAt: this.lastEvictedAt,
      pools: poolDetails,
    }
  }

  /**
   * At least MAX_POOLS, and never fewer than the registered databases: an
   * all-shard read must keep every pool, or each read would evict (and `end()`)
   * a pool another request is still using.
   */
  private poolCapacity(): number {
    return Math.max(
      MessageShardConnectionManager.MAX_POOLS,
      this.readableShardsCache?.shards.length ?? 0,
      this.activeShardsCache?.shards.length ?? 0,
    )
  }

  private evictLeastRecentlyUsed(): void {
    let oldest: [string, PoolEntry] | null = null

    for (const entry of this.pools.entries()) {
      if (!oldest || entry[1].lastUsed < oldest[1].lastUsed) {
        oldest = entry
      }
    }

    if (oldest) {
      const [shardId, poolEntry] = oldest
      poolEntry.pool.end().catch((error) => {
        logger.error(
          { shardId, err: error },
          "Error closing evicted pool for shard",
        )
      })
      if (poolEntry.readPool) {
        poolEntry.readPool.end().catch((error) => {
          logger.error(
            { shardId, err: error },
            "Error closing evicted read pool for shard",
          )
        })
      }
      this.pools.delete(shardId)
      this.lastEvictedAt = new Date()
    }
  }
}
