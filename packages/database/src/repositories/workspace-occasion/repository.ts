import { and, asc, type DatabaseClient, db, eq, sql } from "../../client"
import { workspaceOccasionModel } from "../../schema"
import type { WorkspaceOccasionModel } from "../../types"

const table = workspaceOccasionModel

export type WorkspaceOccasionValues = {
  day: number
  month: number
  name: string
  repeatsYearly: boolean
  year: number | null
}

export const workspaceOccasionRepository = {
  /** Every own date of the workspace, in calendar order. */
  async list(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceOccasionModel[]> {
    return await tx
      .select()
      .from(table)
      .where(eq(table.workspaceId, workspaceId))
      .orderBy(asc(table.month), asc(table.day), asc(table.id))
  },

  /**
   * Adds a date unless the workspace already has `max`. The count and the
   * insert run under one per-workspace advisory lock, so two requests at
   * `max - 1` let only one through. Returns `null` when the limit is reached.
   */
  async createWithinLimit(props: {
    max: number
    values: WorkspaceOccasionValues
    workspaceId: string
  }): Promise<WorkspaceOccasionModel | null> {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace-occasion:${props.workspaceId}`}, 0))`,
      )
      const [{ total }] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(table)
        .where(eq(table.workspaceId, props.workspaceId))
      if (total >= props.max) {
        return null
      }
      const [row] = await tx
        .insert(table)
        .values({ ...props.values, workspaceId: props.workspaceId })
        .returning()
      return row ?? null
    })
  },

  /** Rewrites one date of the workspace; `null` when it is not there. */
  async update(
    props: { id: string; values: WorkspaceOccasionValues; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<WorkspaceOccasionModel | null> {
    const [row] = await tx
      .update(table)
      .set(props.values)
      .where(
        and(eq(table.id, props.id), eq(table.workspaceId, props.workspaceId)),
      )
      .returning()
    return row ?? null
  },

  /** Whether a date of the workspace was deleted (deleting twice is not an error). */
  async delete(
    props: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(table)
      .where(
        and(eq(table.id, props.id), eq(table.workspaceId, props.workspaceId)),
      )
      .returning({ id: table.id })
    return rows.length > 0
  },
}
