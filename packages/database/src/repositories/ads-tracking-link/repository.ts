import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  gte,
  inArray,
  lte,
  sql,
} from "../../client"
import type { AdsTrackingLinkNetwork } from "../../partials/ads-tracking-link"
import { adsCostEntryModel, adsTrackingLinkModel } from "../../schema"
import type { AdsCostEntryModel, AdsTrackingLinkModel } from "../../types"

type WorkspaceScoped = { workspaceId: string }

export const adsTrackingLinkRepository = {
  /**
   * Serializes link creation per workspace for the life of `tx`
   * (transaction-scoped advisory lock), so a count taken after it holds until
   * the insert commits: two concurrent creates cannot both pass the cap.
   */
  async lockCreation(workspaceId: string, tx: DatabaseClient): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ads-tracking-link-create:${workspaceId}`}, 0))`,
    )
  },

  async countInWorkspace(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<number> {
    const [row] = await tx
      .select({ value: count() })
      .from(adsTrackingLinkModel)
      .where(eq(adsTrackingLinkModel.workspaceId, workspaceId))
    return row?.value ?? 0
  },

  async insert(
    values: WorkspaceScoped & {
      inboxId: string
      network: AdsTrackingLinkNetwork
      name: string
      campaignName: string | null
      greeting: string | null
      createdById: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<AdsTrackingLinkModel> {
    const [row] = await tx
      .insert(adsTrackingLinkModel)
      .values(values)
      .returning()
    if (!row) {
      throw new Error("AdsTrackingLink insert returned no row")
    }
    return row
  },

  /** The workspace's links, newest first. */
  async list(
    input: WorkspaceScoped & { limit: number },
    tx: DatabaseClient = db,
  ): Promise<AdsTrackingLinkModel[]> {
    return await tx
      .select()
      .from(adsTrackingLinkModel)
      .where(eq(adsTrackingLinkModel.workspaceId, input.workspaceId))
      .orderBy(desc(adsTrackingLinkModel.id))
      .limit(input.limit)
  },

  async listByIds(
    input: WorkspaceScoped & { ids: readonly string[] },
    tx: DatabaseClient = db,
  ): Promise<AdsTrackingLinkModel[]> {
    if (input.ids.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(adsTrackingLinkModel)
      .where(
        and(
          eq(adsTrackingLinkModel.workspaceId, input.workspaceId),
          inArray(adsTrackingLinkModel.id, [...input.ids]),
        ),
      )
  },

  /** Whether the inbox has at least one tracking link. */
  async existsForInbox(
    input: WorkspaceScoped & { inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: adsTrackingLinkModel.id })
      .from(adsTrackingLinkModel)
      .where(
        and(
          eq(adsTrackingLinkModel.workspaceId, input.workspaceId),
          eq(adsTrackingLinkModel.inboxId, input.inboxId),
        ),
      )
      .limit(1)
    return row !== undefined
  },

  /** One link of the workspace; with `lock`, held FOR UPDATE until the transaction ends. */
  async find(
    input: WorkspaceScoped & { id: string; lock?: boolean },
    tx: DatabaseClient = db,
  ): Promise<AdsTrackingLinkModel | null> {
    const query = tx
      .select()
      .from(adsTrackingLinkModel)
      .where(
        and(
          eq(adsTrackingLinkModel.workspaceId, input.workspaceId),
          eq(adsTrackingLinkModel.id, input.id),
        ),
      )
      .limit(1)
    const [row] = input.lock ? await query.for("update") : await query
    return row ?? null
  },

  async update(
    input: WorkspaceScoped & {
      id: string
      set: { name?: string; campaignName?: string | null; greeting?: string }
    },
    tx: DatabaseClient = db,
  ): Promise<AdsTrackingLinkModel | null> {
    const [row] = await tx
      .update(adsTrackingLinkModel)
      .set({ ...input.set, updatedAt: new Date() })
      .where(
        and(
          eq(adsTrackingLinkModel.workspaceId, input.workspaceId),
          eq(adsTrackingLinkModel.id, input.id),
        ),
      )
      .returning()
    return row ?? null
  },

  /** Deletes the link and, by cascade, its cost entries. Its logged clicks stay. */
  async delete(
    input: WorkspaceScoped & { id: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(adsTrackingLinkModel)
      .where(
        and(
          eq(adsTrackingLinkModel.workspaceId, input.workspaceId),
          eq(adsTrackingLinkModel.id, input.id),
        ),
      )
      .returning({ id: adsTrackingLinkModel.id })
    return rows.length > 0
  },
}

export const adsCostEntryRepository = {
  async insert(
    values: WorkspaceScoped & {
      trackingLinkId: string
      fromDate: string
      toDate: string
      amountMinor: bigint
      currency: string
      createdById: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<AdsCostEntryModel> {
    const [row] = await tx.insert(adsCostEntryModel).values(values).returning()
    if (!row) {
      throw new Error("AdsCostEntry insert returned no row")
    }
    return row
  },

  /**
   * Entries of the given links (every link of the workspace when omitted)
   * with at least one day in `[firstDay, lastDay]` (when given), oldest first.
   */
  async list(
    input: WorkspaceScoped & {
      trackingLinkIds?: readonly string[]
      firstDay?: string
      lastDay?: string
    },
    tx: DatabaseClient = db,
  ): Promise<AdsCostEntryModel[]> {
    if (input.trackingLinkIds?.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(adsCostEntryModel)
      .where(
        and(
          eq(adsCostEntryModel.workspaceId, input.workspaceId),
          input.trackingLinkIds
            ? inArray(adsCostEntryModel.trackingLinkId, [
                ...input.trackingLinkIds,
              ])
            : undefined,
          input.lastDay
            ? lte(adsCostEntryModel.fromDate, input.lastDay)
            : undefined,
          input.firstDay
            ? gte(adsCostEntryModel.toDate, input.firstDay)
            : undefined,
        ),
      )
      .orderBy(asc(adsCostEntryModel.fromDate), asc(adsCostEntryModel.id))
  },

  async delete(
    input: WorkspaceScoped & { id: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(adsCostEntryModel)
      .where(
        and(
          eq(adsCostEntryModel.workspaceId, input.workspaceId),
          eq(adsCostEntryModel.id, input.id),
        ),
      )
      .returning({ id: adsCostEntryModel.id })
    return rows.length > 0
  },
}
