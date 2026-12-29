import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  eq,
  isNull,
  or,
  sql,
} from "../../client"
import { adsSavedViewModel } from "../../schema"
import type { AdsSavedViewModel } from "../../types"

/** Whose views are meant: the workspace's shared ones and the viewer's own (none for a caller without a user). */
type ViewerScope = { workspaceId: string; viewerUserId: string | null }

const visibleTo = ({ workspaceId, viewerUserId }: ViewerScope) =>
  and(
    eq(adsSavedViewModel.workspaceId, workspaceId),
    viewerUserId === null
      ? isNull(adsSavedViewModel.ownerUserId)
      : or(
          isNull(adsSavedViewModel.ownerUserId),
          eq(adsSavedViewModel.ownerUserId, viewerUserId),
        ),
  )

/** A row is the same scope when its owner is the same, NULL (shared) included. */
const sameOwner = (ownerUserId: string | null) =>
  ownerUserId === null
    ? isNull(adsSavedViewModel.ownerUserId)
    : eq(adsSavedViewModel.ownerUserId, ownerUserId)

export const adsSavedViewRepository = {
  /** One page of the views the viewer can see (shared and own), by name; with the total. */
  async list(
    input: ViewerScope & { limit: number; offset: number },
    tx: DatabaseClient = db,
  ): Promise<{ rows: AdsSavedViewModel[]; total: number }> {
    const where = visibleTo(input)
    const [rows, [totalRow]] = await Promise.all([
      tx
        .select()
        .from(adsSavedViewModel)
        .where(where)
        .orderBy(
          asc(sql`lower(${adsSavedViewModel.name})`),
          asc(adsSavedViewModel.id),
        )
        .limit(input.limit)
        .offset(input.offset),
      tx.select({ value: count() }).from(adsSavedViewModel).where(where),
    ])
    return { rows, total: totalRow?.value ?? 0 }
  },

  /** The view when the viewer can see it (shared, or their own); null otherwise, whatever the reason. */
  async findVisible(
    input: ViewerScope & { id: string },
    tx: DatabaseClient = db,
  ): Promise<AdsSavedViewModel | null> {
    const [row] = await tx
      .select()
      .from(adsSavedViewModel)
      .where(and(visibleTo(input), eq(adsSavedViewModel.id, input.id)))
      .limit(1)
    return row ?? null
  },

  async insert(
    values: {
      workspaceId: string
      ownerUserId: string | null
      name: string
      config: Record<string, unknown>
    },
    tx: DatabaseClient = db,
  ): Promise<AdsSavedViewModel> {
    const [row] = await tx.insert(adsSavedViewModel).values(values).returning()
    if (!row) {
      throw new Error("AdsSavedView insert returned no row")
    }
    return row
  },

  /**
   * Changes the given fields of a view still in the scope the caller read it in
   * (`currentOwnerUserId`) and, when `expectedUpdatedAt` is given, still
   * unchanged since then (compared to the millisecond, as the API shows it).
   * Null when the view moved, was deleted or changed in between.
   */
  async update(
    input: {
      workspaceId: string
      id: string
      currentOwnerUserId: string | null
      expectedUpdatedAt?: Date
      ownerUserId: string | null
      name?: string
      config?: Record<string, unknown>
    },
    tx: DatabaseClient = db,
  ): Promise<AdsSavedViewModel | null> {
    const [row] = await tx
      .update(adsSavedViewModel)
      .set({
        // Always later than the revision a caller may hold, to the millisecond
        // the API shows, even for two changes in one transaction or one tick.
        updatedAt: sql`greatest(clock_timestamp(), ${adsSavedViewModel.updatedAt} + interval '1 millisecond')`,
        ownerUserId: input.ownerUserId,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.config === undefined ? {} : { config: input.config }),
      })
      .where(
        and(
          eq(adsSavedViewModel.workspaceId, input.workspaceId),
          eq(adsSavedViewModel.id, input.id),
          sameOwner(input.currentOwnerUserId),
          input.expectedUpdatedAt === undefined
            ? undefined
            : sql`date_trunc('milliseconds', ${adsSavedViewModel.updatedAt}) = ${input.expectedUpdatedAt.toISOString()}::timestamptz`,
        ),
      )
      .returning()
    return row ?? null
  },

  /** True when a view of that scope was there and is gone. */
  async delete(
    input: { workspaceId: string; id: string; ownerUserId: string | null },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const deleted = await tx
      .delete(adsSavedViewModel)
      .where(
        and(
          eq(adsSavedViewModel.workspaceId, input.workspaceId),
          eq(adsSavedViewModel.id, input.id),
          sameOwner(input.ownerUserId),
        ),
      )
      .returning({ id: adsSavedViewModel.id })
    return deleted.length > 0
  },
}
