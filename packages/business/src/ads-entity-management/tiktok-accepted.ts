import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import type { AdsAcceptedReconciler } from "../ads-analytics/network-adapter"
import { valueOfLive } from "./entity-change-decision"
import type { EntityChangeField } from "./entity-change-schema"
import { DUPLICATE_FIELD } from "./entity-structure-rows"
import { recordFieldsInInventory } from "./inventory-record"
import {
  readTiktokEntityLive,
  SCHEDULED_BUDGET_GRACE_MS,
} from "./tiktok-entity-change"
import { reconcileTiktokCopyTask } from "./tiktok-entity-structure"
import { unmarkScheduledBudget } from "./tiktok-scheduled-budget"

/**
 * A budget TikTok accepted and applies later (a daily ad group budget, from
 * 00:00 the next day): a read now. The target is read: `applied`. The old value
 * is NOT a failure (the change may land later): it waits, and past the grace
 * after its time stays `unknown`, never retried.
 */
const reconcileTiktokBudget: AdsAcceptedReconciler = async (change) => {
  const level = adsLevels.safeParse(change.level)
  const isLate =
    Date.now() >
    (change.effectiveAt ?? change.createdAt).getTime() +
      SCHEDULED_BUDGET_GRACE_MS
  const giveUp = { kind: "unknown", code: "writeUnconfirmed" } as const
  if (!level.success) {
    return giveUp
  }
  const read = await readTiktokEntityLive({
    workspaceId: change.workspaceId,
    level: level.data,
    id: change.objectKey,
    adAccountId: change.adAccountKey ?? undefined,
  })
  if (read.state !== "ok") {
    // Gone: nothing to protect. A read that failed waits for the next run: the fence stays.
    return read.code === "notFound" ? giveUp : { kind: "pending" }
  }
  const observed = valueOfLive(read.live, change.field as EntityChangeField)
  const isApplied = observed !== null && observed === change.target
  if (!(isApplied || isLate)) {
    return { kind: "pending" }
  }
  // The fence is lifted only after a read taken after the change's time is stored in the inventory (the activation guard judges the inventory): a failed write keeps it.
  const isStored = await recordFieldsInInventory({
    workspaceId: change.workspaceId,
    network: "tiktok",
    level: level.data,
    objects: [
      {
        adAccountKey: read.live.adAccountId,
        objectKey: change.objectKey,
        observedAt: read.live.observedAt,
        fields: read.live.inventory,
      },
    ],
  })
  if (!isStored) {
    return { kind: "pending" }
  }
  await unmarkScheduledBudget(change.objectKey)
  return isApplied ? { kind: "applied", observed } : { ...giveUp, observed }
}

/** What a TikTok accepted change is waiting for: a copy task, or a scheduled budget. */
export const reconcileTiktokAccepted: AdsAcceptedReconciler = (change) =>
  change.field === DUPLICATE_FIELD
    ? reconcileTiktokCopyTask(change)
    : reconcileTiktokBudget(change)
