import { and, type DatabaseClient, db, eq, sql } from "../../client"
import {
  advertisingAdModel,
  advertisingAdSetModel,
  advertisingCampaignModel,
} from "../../schema"
import type { InventoryAdSetRow, InventoryCampaignRow } from "./repository"

/*
 * Stage 3 PR 1: the targeted writer a write operation (rename, budget, schedule,
 * bid, status) uses to store what it read back from the network, without a
 * claimed sync run (`applyInventoryPass` needs one). It is fenced against the
 * scheduled passes in both directions through `observedAt`, the moment the
 * stored values were observed on the network:
 *  - here, a result is stored only if it was observed after what the row holds;
 *  - in `applyInventoryPass`, a pass keeps the stored value of these fields when
 *    the row was observed after the pass began reading.
 * Stage 3 plan rule 10: `out/plan/ads-stage-3-campaigns-plan.md`.
 */

type EntityFields = Pick<
  InventoryCampaignRow,
  | "name"
  | "configuredStatus"
  | "effectiveStatus"
  | "status"
  | "providerStatus"
  | "statusReasons"
  | "reviewStatus"
  | "dailyBudget"
  | "lifetimeBudget"
  | "spendCap"
  | "startAt"
  | "endAt"
>

/**
 * What a mutation result may write per level. A key left out was not observed
 * and is not touched; `null` is an observed empty value. An ad has no budget,
 * schedule or bid. A result is the read-back of the whole object: the row keeps
 * ONE `observedAt`, so every field the read-back returned must be given (a field
 * left out keeps a value older than the `observedAt` it is stamped with).
 */
export type MutationResultFields = {
  campaign: Partial<EntityFields & Pick<InventoryCampaignRow, "bidStrategy">>
  adSet: Partial<
    EntityFields & Pick<InventoryAdSetRow, "bidStrategy" | "bidAmount">
  >
  ad: Partial<
    Pick<
      EntityFields,
      | "name"
      | "configuredStatus"
      | "effectiveStatus"
      | "status"
      | "providerStatus"
      | "statusReasons"
      | "reviewStatus"
    >
  >
}
export type MutationResultLevel = keyof MutationResultFields

const TARGETS = {
  campaign: {
    table: advertisingCampaignModel,
    keyColumn: advertisingCampaignModel.campaignKey,
  },
  adSet: {
    table: advertisingAdSetModel,
    keyColumn: advertisingAdSetModel.adSetKey,
  },
  ad: { table: advertisingAdModel, keyColumn: advertisingAdModel.adKey },
} as const

export type MutationResultInput<Level extends MutationResultLevel> = {
  workspaceId: string
  advertisingAccountId: string
  level: Level
  /** The network's id of the object (the row's `campaignKey`, `adSetKey` or `adKey`). */
  key: string
  /** When the read-back that produced `fields` was taken. A time in the future is cut to now. */
  observedAt: Date
  fields: MutationResultFields[Level]
}

export const advertisingMutationRepository = {
  /**
   * Stores the fields a write observed on one object. Returns true when the row
   * was updated; false when the object is not in the inventory or the row was
   * observed after `observedAt` (a newer pass or write already holds it:
   * nothing is stored). At the same millisecond the later arrival wins, as it
   * does for a pass; the clocks of the app hosts are assumed in sync (NTP) to far
   * better than the seconds a pass takes. A stored result also clears a tombstone:
   * the network just answered for the object. The comparison value of a row never fenced is its
   * `lastSeenAt`, which is later than the read it came from, so such a row can
   * only refuse a write, never accept a stale one. Sync bookkeeping
   * (`lastSeen*`, tombstones, reasons) is not touched: a write is not a sighting
   * by a pass. Only an UPDATE, so it needs no workspace purge guard (the rows
   * cascade with the account).
   */
  async applyMutationResult<Level extends MutationResultLevel>(
    input: MutationResultInput<Level>,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const now = new Date()
    const observedAt = input.observedAt > now ? now : input.observedAt
    const target = TARGETS[input.level]
    const fieldValues = Object.fromEntries(
      Object.entries(input.fields).filter(([, value]) => value !== undefined),
    )
    const rows = await tx
      .update(target.table)
      .set({
        ...fieldValues,
        observedAt,
        firstMissedAt: null,
        tombstonedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(target.table.workspaceId, input.workspaceId),
          eq(target.table.advertisingAccountId, input.advertisingAccountId),
          eq(target.keyColumn, input.key),
          sql`COALESCE(${target.table.observedAt}, ${target.table.lastSeenAt}) IS NULL OR COALESCE(${target.table.observedAt}, ${target.table.lastSeenAt}) <= ${observedAt}`,
        ),
      )
      .returning({ id: target.table.id })
    return rows.length > 0
  },
}
