import { and, type DatabaseClient, db, eq, gte, sql } from "../../client"
import type { AdsBudgetKind } from "../../partials/ads-create"
import { adsSpendCommitmentModel } from "../../schema"
import type { AdsSpendCommitmentModel } from "../../types"
import { workspaceRepository } from "../workspace/repository"

export type AdsCommitmentInput = {
  network: string
  adAccountKey: string
  resourceKey: string
  currency: string
  /** Daily-equivalent amount, the currency's smallest unit. */
  dailyMinor: string
  stepIndex?: number
  /** A create's reservation names the kind of the resource that will hold the money. */
  budgetKind?: AdsBudgetKind
}

type CommitmentWrite = AdsCommitmentInput & {
  workspaceId: string
  requestId?: string
}

/**
 * Serializes everything that reads and then writes the spend ledger of one
 * workspace (a create's reservation, an activation's check) for the life of the
 * transaction, so two concurrent calls cannot both pass the same ceiling. A
 * database lock, held for statements only: never across a network call.
 */
export async function lockSpendLedger(
  workspaceId: string,
  tx: DatabaseClient,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ads-spend-ledger:${workspaceId}`}, 0))`,
  )
}

/** What one activation did to the ledger for one resource. */
export type ActivationCount = {
  resourceKey: string
  adAccountKey: string
  network: string
  /** A create's reservation was converted in place. */
  convertedReservation: boolean
  /** An earlier activation had already counted this resource: this call must never take it back. */
  alreadyCounted: boolean
  /** The row's `committedAt` as this call wrote it: a later call that counts the resource again changes it, and then this call can no longer take the money back. */
  stamp: string
}

/** Built per call, never at import: callers that mock the query builder import this module too. */
const stampOf = () => sql<string>`${adsSpendCommitmentModel.committedAt}::text`

export const adsCommitmentRepository = {
  /**
   * Runs `write` in a transaction under the purge fence and the workspace's
   * spend lock; `workspaceUnavailable` when the workspace is being purged.
   */
  async withSpendLock<T>(
    workspaceId: string,
    write: (client: DatabaseClient) => Promise<T>,
    tx: DatabaseClient = db,
  ): Promise<T | "workspaceUnavailable"> {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId },
          client,
        ))
      ) {
        return "workspaceUnavailable" as const
      }
      await lockSpendLedger(workspaceId, client)
      return await write(client)
    })
  },

  /**
   * Gives a reservation its real identity (`<budgetKind>:<vendor id>`) once its
   * step holds an object (same transaction as the step's move). The budget
   * resource is the manifest's resource of that kind, else the step's own object.
   */
  async bindReservation(
    client: DatabaseClient,
    input: {
      workspaceId: string
      requestId: string
      stepIndex: number
      vendorObjectId: string
      resources: readonly { kind: string; vendorId: string }[]
    },
  ): Promise<void> {
    const [reservation] = await client
      .select({
        id: adsSpendCommitmentModel.id,
        budgetKind: adsSpendCommitmentModel.budgetKind,
      })
      .from(adsSpendCommitmentModel)
      .where(
        and(
          eq(adsSpendCommitmentModel.workspaceId, input.workspaceId),
          eq(adsSpendCommitmentModel.requestId, input.requestId),
          eq(adsSpendCommitmentModel.stepIndex, input.stepIndex),
          eq(adsSpendCommitmentModel.source, "create"),
          sql`${adsSpendCommitmentModel.resourceKey} LIKE 'pending:%'`,
        ),
      )
      .limit(1)
    if (!reservation?.budgetKind) {
      return
    }
    const vendorId =
      input.resources.find(
        (resource) => resource.kind === reservation.budgetKind,
      )?.vendorId ?? input.vendorObjectId
    await client
      .update(adsSpendCommitmentModel)
      .set({
        resourceKey: `${reservation.budgetKind}:${vendorId}`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(adsSpendCommitmentModel.id, reservation.id))
  },

  /** Writes (or refreshes) the reservations a create declares. */
  async reserve(
    client: DatabaseClient,
    rows: CommitmentWrite[],
  ): Promise<void> {
    if (rows.length === 0) {
      return
    }
    await client
      .insert(adsSpendCommitmentModel)
      .values(
        rows.map((row) => ({
          ...row,
          source: "create" as const,
          state: "reserved" as const,
        })),
      )
      .onConflictDoUpdate({
        target: [
          adsSpendCommitmentModel.workspaceId,
          adsSpendCommitmentModel.network,
          adsSpendCommitmentModel.adAccountKey,
          adsSpendCommitmentModel.resourceKey,
          adsSpendCommitmentModel.source,
        ],
        set: {
          currency: sql`excluded."currency"`,
          dailyMinor: sql`excluded."dailyMinor"`,
          state: sql`'reserved'`,
          budgetKind: sql`excluded."budgetKind"`,
          requestId: sql`excluded."requestId"`,
          stepIndex: sql`excluded."stepIndex"`,
          committedAt: sql`CURRENT_TIMESTAMP`,
          releasedAt: sql`NULL`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })
  },

  /**
   * Counts what an activation turns on. A reservation of the same resource is
   * converted in place (it is never charged twice); otherwise the activation
   * writes its own row. Returns the rows it changed, so a definite refusal can
   * put them back.
   */
  async countActivation(
    client: DatabaseClient,
    rows: CommitmentWrite[],
  ): Promise<ActivationCount[]> {
    const changed: ActivationCount[] = []
    for (const row of rows) {
      const converted = await client
        .update(adsSpendCommitmentModel)
        .set({
          state: "counted",
          // Never lowered inside the window: the largest amount counted for the resource stands.
          dailyMinor: sql`GREATEST(${adsSpendCommitmentModel.dailyMinor}, ${row.dailyMinor}::bigint)`,
          committedAt: sql`CURRENT_TIMESTAMP`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(
          and(
            eq(adsSpendCommitmentModel.workspaceId, row.workspaceId),
            eq(adsSpendCommitmentModel.network, row.network),
            eq(adsSpendCommitmentModel.adAccountKey, row.adAccountKey),
            eq(adsSpendCommitmentModel.resourceKey, row.resourceKey),
            eq(adsSpendCommitmentModel.source, "create"),
            eq(adsSpendCommitmentModel.state, "reserved"),
          ),
        )
        .returning({ stamp: stampOf() })
      let alreadyCounted = false
      let stamp = converted[0]?.stamp ?? ""
      if (converted.length === 0) {
        const [before] = await client
          .select({ state: adsSpendCommitmentModel.state })
          .from(adsSpendCommitmentModel)
          .where(
            and(
              eq(adsSpendCommitmentModel.workspaceId, row.workspaceId),
              eq(adsSpendCommitmentModel.network, row.network),
              eq(adsSpendCommitmentModel.adAccountKey, row.adAccountKey),
              eq(adsSpendCommitmentModel.resourceKey, row.resourceKey),
              eq(adsSpendCommitmentModel.source, "activation"),
            ),
          )
          .limit(1)
        alreadyCounted = before?.state === "counted"
        const [upserted] = await client
          .insert(adsSpendCommitmentModel)
          .values({ ...row, source: "activation", state: "counted" })
          .onConflictDoUpdate({
            target: [
              adsSpendCommitmentModel.workspaceId,
              adsSpendCommitmentModel.network,
              adsSpendCommitmentModel.adAccountKey,
              adsSpendCommitmentModel.resourceKey,
              adsSpendCommitmentModel.source,
            ],
            set: {
              currency: sql`excluded."currency"`,
              // A row released earlier starts again from this amount; one still counted keeps its largest.
              dailyMinor: sql`CASE WHEN ${adsSpendCommitmentModel.state} = 'counted' THEN GREATEST(${adsSpendCommitmentModel.dailyMinor}, excluded."dailyMinor") ELSE excluded."dailyMinor" END`,
              state: sql`'counted'`,
              committedAt: sql`CURRENT_TIMESTAMP`,
              releasedAt: sql`NULL`,
              updatedAt: sql`CURRENT_TIMESTAMP`,
            },
          })
          .returning({ stamp: stampOf() })
        stamp = upserted?.stamp ?? ""
      }
      changed.push({
        resourceKey: row.resourceKey,
        adAccountKey: row.adAccountKey,
        network: row.network,
        convertedReservation: converted.length > 0,
        alreadyCounted,
        stamp,
      })
    }
    return changed
  },

  /** A definite refusal of the send: the activation's own row is released, a converted reservation goes back to `reserved`, but only while no later call has counted the resource again. */
  async undoActivation(
    client: DatabaseClient,
    input: {
      workspaceId: string
      network: string
      adAccountKey: string
      resourceKey: string
      convertedReservation: boolean
      stamp: string
    },
  ): Promise<void> {
    const scope = and(
      eq(adsSpendCommitmentModel.workspaceId, input.workspaceId),
      eq(adsSpendCommitmentModel.network, input.network),
      eq(adsSpendCommitmentModel.adAccountKey, input.adAccountKey),
      eq(adsSpendCommitmentModel.resourceKey, input.resourceKey),
    )
    await client
      .update(adsSpendCommitmentModel)
      .set(
        input.convertedReservation
          ? { state: "reserved", updatedAt: sql`CURRENT_TIMESTAMP` }
          : {
              state: "released",
              releasedAt: sql`CURRENT_TIMESTAMP`,
              updatedAt: sql`CURRENT_TIMESTAMP`,
            },
      )
      .where(
        and(
          scope,
          eq(
            adsSpendCommitmentModel.source,
            input.convertedReservation ? "create" : "activation",
          ),
          eq(adsSpendCommitmentModel.state, "counted"),
          // Only the call that wrote the row's latest count may take it back.
          sql`${stampOf()} = ${input.stamp}`,
        ),
      )
  },

  /** Releases what a request reserved (cleanup, or a step that will never run). */
  async releaseOfRequest(
    client: DatabaseClient,
    input: { workspaceId: string; requestId: string; stepIndex?: number },
  ): Promise<void> {
    await client
      .update(adsSpendCommitmentModel)
      .set({
        state: "released",
        releasedAt: sql`CURRENT_TIMESTAMP`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(
        and(
          eq(adsSpendCommitmentModel.workspaceId, input.workspaceId),
          eq(adsSpendCommitmentModel.requestId, input.requestId),
          input.stepIndex === undefined
            ? undefined
            : eq(adsSpendCommitmentModel.stepIndex, input.stepIndex),
          sql`${adsSpendCommitmentModel.state} <> 'released'`,
        ),
      )
  },

  /** True when the resource has a `counted` row that is not released: something turned it on through this product. */
  async hasCounted(
    input: {
      workspaceId: string
      network: string
      adAccountKey: string
      resourceKey: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: adsSpendCommitmentModel.id })
      .from(adsSpendCommitmentModel)
      .where(
        and(
          eq(adsSpendCommitmentModel.workspaceId, input.workspaceId),
          eq(adsSpendCommitmentModel.network, input.network),
          eq(adsSpendCommitmentModel.adAccountKey, input.adAccountKey),
          eq(adsSpendCommitmentModel.resourceKey, input.resourceKey),
          eq(adsSpendCommitmentModel.state, "counted"),
        ),
      )
      .limit(1)
    return Boolean(row)
  },

  /** What still counts: not released, committed at or after `since`. */
  async listWindow(
    client: DatabaseClient,
    input: { workspaceId: string; since: Date },
  ): Promise<
    Pick<
      AdsSpendCommitmentModel,
      | "network"
      | "adAccountKey"
      | "resourceKey"
      | "currency"
      | "dailyMinor"
      | "state"
      | "source"
    >[]
  > {
    return await client
      .select({
        network: adsSpendCommitmentModel.network,
        adAccountKey: adsSpendCommitmentModel.adAccountKey,
        resourceKey: adsSpendCommitmentModel.resourceKey,
        currency: adsSpendCommitmentModel.currency,
        dailyMinor: adsSpendCommitmentModel.dailyMinor,
        state: adsSpendCommitmentModel.state,
        source: adsSpendCommitmentModel.source,
      })
      .from(adsSpendCommitmentModel)
      .where(
        and(
          eq(adsSpendCommitmentModel.workspaceId, input.workspaceId),
          sql`${adsSpendCommitmentModel.state} <> 'released'`,
          gte(adsSpendCommitmentModel.committedAt, input.since),
        ),
      )
  },

  async listOfRequest(
    input: { workspaceId: string; requestId: string },
    tx: DatabaseClient = db,
  ): Promise<AdsSpendCommitmentModel[]> {
    return await tx
      .select()
      .from(adsSpendCommitmentModel)
      .where(
        and(
          eq(adsSpendCommitmentModel.workspaceId, input.workspaceId),
          eq(adsSpendCommitmentModel.requestId, input.requestId),
        ),
      )
  },
}
