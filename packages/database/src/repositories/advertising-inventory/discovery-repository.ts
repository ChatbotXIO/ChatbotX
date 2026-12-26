import { and, type DatabaseClient, db, eq, sql } from "../../client"
import type {
  AdvertisingAuthorizationKind,
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
  AdvertisingSyncWaitReason,
} from "../../partials"
import { advertisingAuthorizationDiscoveryModel } from "../../schema"
import { workspaceRepository } from "../workspace/repository"

const DISCOVERY_SOURCES = [
  {
    table: "IntegrationFacebookAds",
    network: "meta",
    kind: "facebookAdsWorkspace",
  },
  {
    table: "MessagingAdsConnection",
    network: "meta",
    kind: "messagingAdsConnection",
  },
  { table: "IntegrationGoogleAds", network: "google", kind: "googleAds" },
  { table: "IntegrationTiktokAds", network: "tiktok", kind: "tiktokAds" },
] as const

/** At most this many missing rows per source are created by one rediscovery request (a workspace has one connection per source, a few channels). */
const SEED_LIMIT_PER_WORKSPACE = 100

export type RediscoveryRequestResult =
  | { kind: "queued" }
  | { kind: "cooldown"; retryAfterSeconds: number }
  /** No ads connection to discover (or the workspace is being purged). */
  | { kind: "noConnection" }

/** Re-discovery period of a workspace whose last discovery ended. */
export const DISCOVERY_PERIOD_MS = 6 * 60 * 60 * 1000
/** A queued discovery whose job never ran, or a running one whose worker stopped, is taken again after this. */
export const DISCOVERY_LOST_AFTER_MS = 15 * 60 * 1000

/**
 * Discovery runs per workspace, never per authorization: every authorization
 * row of a workspace moves together under ONE claim token. Only the job that
 * carries the token may start it, every write holds the rows `FOR UPDATE` and
 * checks the token again, so a superseded run cannot write.
 */
export const advertisingDiscoveryRepository = {
  /**
   * Creates the discovery rows no connection has yet (due now), at most
   * `limit` per source per call, for one workspace or for the fleet (the
   * maintenance job). The connection tables are only read. Fenced against a
   * workspace purge: a workspace being purged gets no row, and the key share
   * held on the workspace until commit keeps a purge from starting meanwhile.
   */
  async seedMissing(
    input: { limit: number; now: Date; workspaceId?: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    let seededCount = 0
    for (const source of DISCOVERY_SOURCES) {
      const table = sql.raw(`"${source.table}"`)
      const workspaceFilter = input.workspaceId
        ? sql`AND c."workspaceId" = ${input.workspaceId}::bigint`
        : sql``
      seededCount += await tx.transaction(async (client) => {
        const missingConnections = await client.execute<{
          id: string
          workspaceId: string
        }>(sql`
          SELECT c."id"::text AS "id", c."workspaceId"::text AS "workspaceId"
          FROM ${table} c
          JOIN "Workspace" w ON w."id" = c."workspaceId" AND w."purgeStartedAt" IS NULL
          WHERE NOT EXISTS (
            SELECT 1 FROM ${advertisingAuthorizationDiscoveryModel} d
            WHERE d."workspaceId" = c."workspaceId"
              AND d."authorizationKind" = ${source.kind}
              AND d."authorizationId" = c."id"::text
          )
          ${workspaceFilter}
          ORDER BY c."id"
          LIMIT ${input.limit}
          FOR KEY SHARE OF w
        `)
        if (missingConnections.rows.length === 0) {
          return 0
        }
        const inserted = await client
          .insert(advertisingAuthorizationDiscoveryModel)
          .values(
            missingConnections.rows.map((row) => ({
              workspaceId: row.workspaceId,
              network: source.network,
              authorizationKind: source.kind,
              authorizationId: row.id,
              nextDiscoveryAt: input.now,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: advertisingAuthorizationDiscoveryModel.id })
        return inserted.length
      })
    }
    return seededCount
  },

  /**
   * Asks for a discovery of the workspace now: its missing rows are created,
   * waiting rows come due at once, and a run already queued or running runs
   * once more right after it ends (`finish`). With `cooldownMs`, a request
   * inside the cooldown of the previous one is refused. Fenced against a
   * workspace purge.
   */
  async requestRediscovery(
    input: { workspaceId: string; now: Date; cooldownMs: number | null },
    tx: DatabaseClient = db,
  ): Promise<RediscoveryRequestResult> {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return { kind: "noConnection" } as const
      }
      await advertisingDiscoveryRepository.seedMissing(
        {
          limit: SEED_LIMIT_PER_WORKSPACE,
          now: input.now,
          workspaceId: input.workspaceId,
        },
        client,
      )
      const rows = await client
        .select({
          id: advertisingAuthorizationDiscoveryModel.id,
          lastRequestedAt:
            advertisingAuthorizationDiscoveryModel.lastRequestedAt,
        })
        .from(advertisingAuthorizationDiscoveryModel)
        .where(
          eq(
            advertisingAuthorizationDiscoveryModel.workspaceId,
            input.workspaceId,
          ),
        )
        .orderBy(advertisingAuthorizationDiscoveryModel.id)
        .for("update")
      if (rows.length === 0) {
        return { kind: "noConnection" } as const
      }
      const lastRequestedAtMs = Math.max(
        0,
        ...rows.map((row) => row.lastRequestedAt?.getTime() ?? 0),
      )
      const nextAllowedAtMs = lastRequestedAtMs + (input.cooldownMs ?? 0)
      if (input.cooldownMs !== null && nextAllowedAtMs > input.now.getTime()) {
        return {
          kind: "cooldown",
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((nextAllowedAtMs - input.now.getTime()) / 1000),
          ),
        } as const
      }
      await client
        .update(advertisingAuthorizationDiscoveryModel)
        .set({
          lastRequestedAt: input.now,
          nextDiscoveryAt: sql`CASE WHEN ${advertisingAuthorizationDiscoveryModel.status} = 'idle' THEN LEAST(COALESCE(${advertisingAuthorizationDiscoveryModel.nextDiscoveryAt}, ${input.now}), ${input.now}) ELSE ${advertisingAuthorizationDiscoveryModel.nextDiscoveryAt} END`,
          updatedAt: sql`CASE WHEN ${advertisingAuthorizationDiscoveryModel.status} = 'idle' THEN ${input.now} ELSE ${advertisingAuthorizationDiscoveryModel.updatedAt} END`,
        })
        .where(
          eq(
            advertisingAuthorizationDiscoveryModel.workspaceId,
            input.workspaceId,
          ),
        )
      return { kind: "queued" } as const
    })
  },

  /** The workspace's discovery rows (one per authorization): what the health shows per network. */
  async listForWorkspace(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ) {
    return await tx
      .select({
        network: advertisingAuthorizationDiscoveryModel.network,
        status: advertisingAuthorizationDiscoveryModel.status,
        nextDiscoveryAt: advertisingAuthorizationDiscoveryModel.nextDiscoveryAt,
        lastAttemptAt: advertisingAuthorizationDiscoveryModel.lastAttemptAt,
        lastCompletedAt: advertisingAuthorizationDiscoveryModel.lastCompletedAt,
        lastErrorCategory:
          advertisingAuthorizationDiscoveryModel.lastErrorCategory,
        waitReason: advertisingAuthorizationDiscoveryModel.waitReason,
        lastRequestedAt: advertisingAuthorizationDiscoveryModel.lastRequestedAt,
      })
      .from(advertisingAuthorizationDiscoveryModel)
      .where(
        eq(
          advertisingAuthorizationDiscoveryModel.workspaceId,
          input.workspaceId,
        ),
      )
  },

  /** Deletes the rows of connections that no longer exist (a disconnect), at most `limit` per source per call. */
  async pruneOrphans(
    input: { limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    let deletedCount = 0
    for (const source of DISCOVERY_SOURCES) {
      const table = sql.raw(`"${source.table}"`)
      const result = await tx.execute<Record<string, unknown>>(sql`
        DELETE FROM ${advertisingAuthorizationDiscoveryModel}
        WHERE "id" IN (
          SELECT d."id" FROM ${advertisingAuthorizationDiscoveryModel} d
          WHERE d."authorizationKind" = ${source.kind}
            AND NOT EXISTS (
              SELECT 1 FROM ${table} c
              WHERE c."workspaceId" = d."workspaceId" AND c."id"::text = d."authorizationId"
            )
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
        )
      `)
      deletedCount += result.rowCount ?? 0
    }
    return deletedCount
  },

  /**
   * Picks the workspaces to discover: a waiting row past its time, a queued one
   * whose job was lost, a running one whose worker stopped. Per picked workspace,
   * under a lock on ALL its rows (taken in id order, so two scanners queue and
   * never deadlock), the workspace's own state is rechecked first: a workspace
   * whose run is healthy (running with a fresh heartbeat, or queued a moment
   * ago) is left alone however many new authorization rows are due, so a new
   * connection never invalidates a healthy claim; its row is picked up after the
   * run ends. Otherwise every row moves to `queued` under a NEW token.
   */
  async queueDue(
    input: { limit: number; now: Date },
    tx: DatabaseClient = db,
  ): Promise<{ workspaceId: string; token: string }[]> {
    const lostBefore = new Date(input.now.getTime() - DISCOVERY_LOST_AFTER_MS)
    const nextDiscoveryAt = new Date(input.now.getTime() + DISCOVERY_PERIOD_MS)
    return await tx.transaction(async (client) => {
      const dueWorkspaceIds = new Set<string>()
      const dueWorkspaceQueries = [
        sql`SELECT "workspaceId"::text AS "workspaceId" FROM ${advertisingAuthorizationDiscoveryModel} WHERE "status" = 'idle' AND "nextDiscoveryAt" <= ${input.now} ORDER BY "nextDiscoveryAt", "id" LIMIT ${input.limit}`,
        sql`SELECT "workspaceId"::text AS "workspaceId" FROM ${advertisingAuthorizationDiscoveryModel} WHERE "status" = 'queued' AND "updatedAt" < ${lostBefore} ORDER BY "updatedAt", "id" LIMIT ${input.limit}`,
        sql`SELECT "workspaceId"::text AS "workspaceId" FROM ${advertisingAuthorizationDiscoveryModel} WHERE "status" = 'running' AND "lastHeartbeatAt" < ${lostBefore} ORDER BY "lastHeartbeatAt", "id" LIMIT ${input.limit}`,
      ]
      for (const query of dueWorkspaceQueries) {
        const dueRows = await client.execute<{ workspaceId: string }>(query)
        for (const row of dueRows.rows) {
          dueWorkspaceIds.add(row.workspaceId)
        }
      }
      const queuedWorkspaces: { workspaceId: string; token: string }[] = []
      for (const workspaceId of [...dueWorkspaceIds].slice(0, input.limit)) {
        const lockedRows = await client
          .select()
          .from(advertisingAuthorizationDiscoveryModel)
          .where(
            eq(advertisingAuthorizationDiscoveryModel.workspaceId, workspaceId),
          )
          .orderBy(advertisingAuthorizationDiscoveryModel.id)
          .for("update", { skipLocked: true })
        const allRows = await client
          .select({ id: advertisingAuthorizationDiscoveryModel.id })
          .from(advertisingAuthorizationDiscoveryModel)
          .where(
            eq(advertisingAuthorizationDiscoveryModel.workspaceId, workspaceId),
          )
        if (lockedRows.length === 0 || lockedRows.length < allRows.length) {
          // Another scanner or a worker holds some of the rows: it owns the workspace now.
          continue
        }
        const hasHealthyRun = lockedRows.some(
          (row) =>
            (row.status === "running" &&
              (row.lastHeartbeatAt?.getTime() ?? 0) >= lostBefore.getTime()) ||
            (row.status === "queued" && row.updatedAt >= lostBefore),
        )
        const isDue = lockedRows.some(
          (row) =>
            (row.status === "idle" &&
              (row.nextDiscoveryAt?.getTime() ?? Number.MAX_SAFE_INTEGER) <=
                input.now.getTime()) ||
            (row.status === "queued" && row.updatedAt < lostBefore) ||
            (row.status === "running" &&
              (row.lastHeartbeatAt?.getTime() ?? 0) < lostBefore.getTime()),
        )
        if (hasHealthyRun || !isDue) {
          continue
        }
        const claimToken = crypto.randomUUID()
        await client
          .update(advertisingAuthorizationDiscoveryModel)
          .set({
            status: "queued",
            claimToken,
            lastHeartbeatAt: null,
            nextDiscoveryAt,
            updatedAt: input.now,
          })
          .where(
            eq(advertisingAuthorizationDiscoveryModel.workspaceId, workspaceId),
          )
        queuedWorkspaces.push({ workspaceId, token: claimToken })
      }
      return queuedWorkspaces
    })
  },

  /** Takes the discovery: only the job that carries the workspace's queued token. */
  async claim(
    input: { workspaceId: string; token: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(advertisingAuthorizationDiscoveryModel)
      .set({
        status: "running",
        lastHeartbeatAt: input.now,
        lastAttemptAt: input.now,
        attempts: sql`${advertisingAuthorizationDiscoveryModel.attempts} + 1`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(
            advertisingAuthorizationDiscoveryModel.workspaceId,
            input.workspaceId,
          ),
          eq(advertisingAuthorizationDiscoveryModel.claimToken, input.token),
          eq(advertisingAuthorizationDiscoveryModel.status, "queued"),
        ),
      )
      .returning({ id: advertisingAuthorizationDiscoveryModel.id })
    return rows.length > 0
  },

  async heartbeat(
    input: { workspaceId: string; token: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(advertisingAuthorizationDiscoveryModel)
      .set({ lastHeartbeatAt: input.now })
      .where(
        and(
          eq(
            advertisingAuthorizationDiscoveryModel.workspaceId,
            input.workspaceId,
          ),
          eq(advertisingAuthorizationDiscoveryModel.claimToken, input.token),
          eq(advertisingAuthorizationDiscoveryModel.status, "running"),
        ),
      )
      .returning({ id: advertisingAuthorizationDiscoveryModel.id })
    return rows.length > 0
  },

  /**
   * Locks the workspace's discovery rows inside the caller's transaction and
   * says whether the token still owns them and the workspace is not being
   * purged (its key share is held until commit): every write of a discovery
   * pass starts here and stops when this is false.
   */
  async lockClaimedRows(
    input: { workspaceId: string; token: string },
    tx: DatabaseClient,
  ): Promise<boolean> {
    // The purge fence first (the order a purge takes): a workspace being purged gets no write.
    if (
      !(await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId: input.workspaceId },
        tx,
      ))
    ) {
      return false
    }
    const rows = await tx
      .select({ id: advertisingAuthorizationDiscoveryModel.id })
      .from(advertisingAuthorizationDiscoveryModel)
      .where(
        and(
          eq(
            advertisingAuthorizationDiscoveryModel.workspaceId,
            input.workspaceId,
          ),
          eq(advertisingAuthorizationDiscoveryModel.claimToken, input.token),
          eq(advertisingAuthorizationDiscoveryModel.status, "running"),
        ),
      )
      .for("update")
    return rows.length > 0
  },

  /**
   * How a network's listing ended, on every discovery row of the network: a
   * failure that names no authorization (a closed gate, a temporary error, a
   * missing permission) still says the listing failed and why. Call inside
   * the owning transaction; `recordResult` then refines each authorization.
   */
  async recordNetworkOutcome(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      now: Date
      errorCategory: AdvertisingSyncErrorCategory | null
      waitReason: AdvertisingSyncWaitReason | null
    },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx
      .update(advertisingAuthorizationDiscoveryModel)
      .set({
        lastErrorCategory: input.errorCategory,
        waitReason: input.waitReason,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(
            advertisingAuthorizationDiscoveryModel.workspaceId,
            input.workspaceId,
          ),
          eq(advertisingAuthorizationDiscoveryModel.network, input.network),
        ),
      )
  },

  /** What one authorization's discovery found (created on first use). Call inside the owning transaction. */
  async recordResult(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      authorizationKind: AdvertisingAuthorizationKind
      authorizationId: string
      generation: number
      now: Date
      errorCategory: AdvertisingSyncErrorCategory | null
      isCompleted: boolean
    },
    tx: DatabaseClient,
  ) {
    await tx
      .insert(advertisingAuthorizationDiscoveryModel)
      .values({
        workspaceId: input.workspaceId,
        network: input.network,
        authorizationKind: input.authorizationKind,
        authorizationId: input.authorizationId,
        lastAttemptAt: input.now,
        lastCompletedAt: input.isCompleted ? input.now : null,
        lastTraversalGeneration: input.isCompleted ? input.generation : 0,
        lastErrorCategory: input.errorCategory,
      })
      .onConflictDoUpdate({
        target: [
          advertisingAuthorizationDiscoveryModel.workspaceId,
          advertisingAuthorizationDiscoveryModel.authorizationKind,
          advertisingAuthorizationDiscoveryModel.authorizationId,
        ],
        set: {
          lastAttemptAt: input.now,
          lastErrorCategory: input.errorCategory,
          waitReason: null,
          ...(input.isCompleted
            ? {
                lastCompletedAt: input.now,
                lastTraversalGeneration: input.generation,
              }
            : {}),
          updatedAt: input.now,
        },
      })
  },

  /**
   * Ends the run: the rows wait again until `nextDiscoveryAt` (sooner after a
   * failure), or come due at once when a rediscovery was asked for after this
   * run was claimed. Returns false when superseded.
   */
  async finish(
    input: {
      workspaceId: string
      token: string
      now: Date
      nextDiscoveryAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(advertisingAuthorizationDiscoveryModel)
      .set({
        status: "idle",
        claimToken: null,
        lastHeartbeatAt: null,
        nextDiscoveryAt: sql`CASE WHEN ${advertisingAuthorizationDiscoveryModel.lastRequestedAt} > ${advertisingAuthorizationDiscoveryModel.lastAttemptAt} THEN ${input.now}::timestamptz ELSE ${input.nextDiscoveryAt}::timestamptz END`,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(
            advertisingAuthorizationDiscoveryModel.workspaceId,
            input.workspaceId,
          ),
          eq(advertisingAuthorizationDiscoveryModel.claimToken, input.token),
          eq(advertisingAuthorizationDiscoveryModel.status, "running"),
        ),
      )
      .returning({ id: advertisingAuthorizationDiscoveryModel.id })
    return rows.length > 0
  },
}
