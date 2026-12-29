import { type DatabaseClient, db, sql } from "../../client"
import type {
  AdsLeadCapabilities,
  AdsLeadRolloutMode,
} from "../../partials/ads-lead"

/** How long a process may stay silent before it no longer counts as running. */
const NODE_RETENTION_MINUTES = 60

export type AdsLeadRolloutNodeKind = "builder" | "worker"

export type AdsLeadRolloutNodeHeartbeat = {
  nodeId: string
  kind: AdsLeadRolloutNodeKind
  protocol: number
  build?: string | null
  processId: string
  scannerReady: boolean
}

export type AdsLeadRolloutRow = {
  mode: AdsLeadRolloutMode
  hold: boolean
  quietUntil: Date | null
  /** The quiet period after a flip has not ended yet, by the database clock. */
  inQuietPeriod: boolean
  firstProtocol1At: Date | null
  everEnabledAt: Date | null
  capabilities: AdsLeadCapabilities
}

export type AdsLeadRolloutNode = {
  kind: AdsLeadRolloutNodeKind
  protocol: number
  processId: string
  scannerReady: boolean
  /** Seconds since the node's last heartbeat, by the database clock. */
  silentSeconds: number
}

const rolloutColumns = () => sql`"mode", "hold", "quietUntil",
  ("quietUntil" IS NOT NULL AND "quietUntil" > now()) AS "inQuietPeriod",
  "firstProtocol1At", "everEnabledAt", "capabilities"`

/** What one process tells the rollout about itself, and what the controller reads before it flips the engine. */
export const adsLeadRolloutRepository = {
  /**
   * A process proves it is alive and which protocol it speaks. The first heartbeat of any
   * protocol also records, once and for good, that the compatibility release has run.
   */
  async recordHeartbeat(node: AdsLeadRolloutNodeHeartbeat): Promise<void> {
    await db.execute(sql`
      INSERT INTO "AdsLeadRolloutNode" ("nodeId", "kind", "protocol", "build", "processId", "scannerReady", "lastSeen")
      VALUES (${node.nodeId}, ${node.kind}, ${node.protocol}, ${node.build ?? null}, ${node.processId}, ${node.scannerReady}, now())
      ON CONFLICT ("nodeId") DO UPDATE SET
        "protocol" = EXCLUDED."protocol", "build" = EXCLUDED."build", "processId" = EXCLUDED."processId",
        "scannerReady" = EXCLUDED."scannerReady", "lastSeen" = now()
    `)
    await db.execute(sql`
      DELETE FROM "AdsLeadRolloutNode"
      WHERE "lastSeen" < now() - make_interval(mins => ${NODE_RETENTION_MINUTES})
    `)
    await db.execute(sql`
      UPDATE "AdsLeadRollout" SET "firstProtocol1At" = now()
      WHERE "id" = 1 AND "firstProtocol1At" IS NULL
    `)
  },

  /** The rollout row under a shared lock (conflicts with a flip, so it cannot change before commit). */
  async readForShare(tx: DatabaseClient): Promise<AdsLeadRolloutRow | null> {
    const result = await tx.execute<AdsLeadRolloutRow>(
      sql`SELECT ${rolloutColumns()} FROM "AdsLeadRollout" WHERE "id" = 1 FOR SHARE`,
    )
    return result.rows[0] ?? null
  },

  /** The rollout row under the exclusive lock the controller flips under. */
  async lockForUpdate(tx: DatabaseClient): Promise<AdsLeadRolloutRow | null> {
    const result = await tx.execute<AdsLeadRolloutRow>(
      sql`SELECT ${rolloutColumns()} FROM "AdsLeadRollout" WHERE "id" = 1 FOR UPDATE`,
    )
    return result.rows[0] ?? null
  },

  /**
   * The capability floors without a lock: a cheap check before an advance, never a decision
   * on its own (every use of a capability re-reads the row `FOR SHARE`).
   */
  async readCapabilities(
    client: DatabaseClient = db,
  ): Promise<AdsLeadCapabilities | null> {
    const result = await client.execute<{ capabilities: AdsLeadCapabilities }>(
      sql`SELECT "capabilities" FROM "AdsLeadRollout" WHERE "id" = 1`,
    )
    return result.rows[0]?.capabilities ?? null
  },

  /**
   * Raises the processing and maintenance floors to `floor` under the row's exclusive lock,
   * inside the caller's transaction: a process that reads the floors `FOR SHARE` either
   * finished before this transaction or sees the new floors. Never lowers a floor. Skips the
   * exclusive lock (which every claim and receipt insert would queue behind) when the floors
   * are already there.
   */
  async advanceCapabilities(tx: DatabaseClient, floor: number): Promise<void> {
    const current = await adsLeadRolloutRepository.readCapabilities(tx)
    if (
      current &&
      current.processing >= floor &&
      current.maintenance >= floor
    ) {
      return
    }
    await adsLeadRolloutRepository.lockForUpdate(tx)
    await tx.execute(sql`
      UPDATE "AdsLeadRollout"
      SET "capabilities" = jsonb_set(
            jsonb_set("capabilities", '{processing}', to_jsonb(GREATEST(("capabilities"->>'processing')::int, ${floor}::int))),
            '{maintenance}', to_jsonb(GREATEST(("capabilities"->>'maintenance')::int, ${floor}::int))),
          "updatedAt" = now()
      WHERE "id" = 1
    `)
  },

  async listNodes(
    tx: DatabaseClient,
    withinMinutes: number,
  ): Promise<AdsLeadRolloutNode[]> {
    const result = await tx.execute<AdsLeadRolloutNode>(sql`
      SELECT "kind", "protocol", "processId", "scannerReady",
        extract(epoch FROM now() - "lastSeen")::int AS "silentSeconds"
      FROM "AdsLeadRolloutNode"
      WHERE "lastSeen" > now() - make_interval(mins => ${withinMinutes})
    `)
    return result.rows
  },

  /** Catalog facts the flip depends on: the identity index is valid, the guard trigger is installed and enabled. */
  async catalogReady(tx: DatabaseClient): Promise<boolean> {
    const result = await tx.execute<{ ready: boolean }>(sql`
      SELECT (
        EXISTS (
          SELECT 1 FROM pg_index
          WHERE indexrelid = to_regclass('"FacebookLeadAdsLead_identity_key"') AND indisvalid
        )
        AND EXISTS (
          SELECT 1 FROM pg_trigger trigger
          JOIN pg_proc function ON function.oid = trigger.tgfoid
          WHERE trigger.tgname = 'FacebookLeadAdsLead_1_guard'
            AND trigger.tgrelid = to_regclass('"FacebookLeadAdsLead"')
            AND trigger.tgenabled = 'O'
            AND function.prosrc LIKE '%are accepted as receipts%'
            AND function.prosrc LIKE '%identity was erased%'
        )
      ) AS "ready"
    `)
    return result.rows[0]?.ready === true
  },

  /** Whether any first-processor row exists, and whether a pre-compatibility writer inserted one recently. */
  async legacyFacts(
    tx: DatabaseClient,
    recentMinutes: number,
  ): Promise<{ hasLegacyRows: boolean; hasRecentOldWriter: boolean }> {
    const result = await tx.execute<{
      hasLegacyRows: boolean
      hasRecentOldWriter: boolean
    }>(sql`
      SELECT
        EXISTS (SELECT 1 FROM "FacebookLeadAdsLead" WHERE "state" = 'legacy') AS "hasLegacyRows",
        EXISTS (
          SELECT 1 FROM "FacebookLeadAdsLead"
          WHERE "engineProtocol" IS NULL AND "createdAt" > now() - make_interval(mins => ${recentMinutes})
        ) AS "hasRecentOldWriter"
    `)
    return result.rows[0] ?? { hasLegacyRows: false, hasRecentOldWriter: false }
  },

  async flipToReceipts(
    tx: DatabaseClient,
    input: { quietMinutes: number; processingProtocol: number },
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE "AdsLeadRollout"
      SET "mode" = 'receipts',
          "quietUntil" = now() + make_interval(mins => ${input.quietMinutes}),
          "everEnabledAt" = COALESCE("everEnabledAt", now()),
          "capabilities" = jsonb_set("capabilities", '{processing}', to_jsonb(GREATEST(("capabilities"->>'processing')::int, ${input.processingProtocol}::int))),
          "updatedAt" = now()
      WHERE "id" = 1
    `)
  },

  /** Holds the rollout and sets the mode back to the first processor, under the exclusive lock (waits for in-flight acceptances). */
  async holdAndReturnToLegacy(
    tx: DatabaseClient,
    reason: string,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE "AdsLeadRollout"
      SET "mode" = 'legacy', "hold" = true, "holdReason" = ${reason}, "updatedAt" = now()
      WHERE "id" = 1
    `)
  },

  async releaseHold(): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadRollout" SET "hold" = false, "holdReason" = NULL, "updatedAt" = now() WHERE "id" = 1
    `)
  },

  /**
   * What is left before the new engine can be switched off without losing a lead: rows
   * that are not final (an erased row is final), retryable failures (due or not), and rows holding a live lease.
   */
  async drainStatus(
    client: DatabaseClient = db,
  ): Promise<{ inFlight: number; retryable: number; leased: number }> {
    const result = await client.execute<{
      inFlight: string
      retryable: string
      leased: string
    }>(sql`
      SELECT
        count(*) FILTER (WHERE "state" IN ('received', 'processing', 'partial'))::text AS "inFlight",
        count(*) FILTER (WHERE "state" = 'failed' AND "failureClass" = 'retryable')::text AS "retryable",
        count(*) FILTER (WHERE "state" = 'processing' AND "processingLeaseUntil" > now())::text AS "leased"
      FROM "FacebookLeadAdsLead"
      WHERE "state" IN ('received', 'processing', 'partial', 'failed') AND "erasedAt" IS NULL
    `)
    const row = result.rows[0]
    return {
      inFlight: Number(row?.inFlight ?? 0),
      retryable: Number(row?.retryable ?? 0),
      leased: Number(row?.leased ?? 0),
    }
  },
}
