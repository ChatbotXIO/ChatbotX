import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { distributedStore } from "@chatbotx.io/redis"
import type { AdsReportingAdapter } from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import type { EntityChangeCode } from "./entity-change-schema"

// The fences of a TikTok budget change that is not settled in our inventory yet:
// a daily ad group budget scheduled for midnight (until the applied budget is
// stored), and any budget write just made (a short while). A second change and
// a switch-on both wait for them. Fail closed: a marker that cannot be written
// stops the change before it is sent, one that cannot be read refuses.

const SECONDS_PER_MINUTE = 60

/** How long a scheduled budget keeps its fence past its time: the reconciliation's grace (6 hours) and an hour for the inventory write. */
const SCHEDULED_EVIDENCE_SECONDS = 7 * 60 * 60

/** The fence of an immediate budget write lasts this long: the read-back is stored in the inventory within it. */
const BUDGET_CHANGED_SECONDS = 2 * SECONDS_PER_MINUTE

/** The key of the marker "a daily budget of this ad group is scheduled": TikTok's objects are shared by every workspace that reaches the advertiser, so the markers hold no workspace. */
const scheduledMarkerKey = (id: string): string =>
  `ads:tiktok:scheduled-budget:${id}`
/** The key of the marker "this campaign's or ad group's budget was just written". */
const changedMarkerKey = (id: string): string =>
  `ads:tiktok:budget-changed:${id}`

type Refusal = { code: EntityChangeCode; retryAfterSeconds?: number }

const UNREADABLE: Refusal = { code: "providerUnavailable" }

/**
 * A scheduled daily budget of this object that TikTok has accepted (or may
 * have: a send whose answer is not stored yet) and not yet applied and stored
 * in the inventory: a second change must wait, or it would be judged against
 * the value that is about to be replaced and could overwrite the scheduled
 * one. Two sources: the marker the send leaves in Redis BEFORE it sends (also
 * covers another workspace), and our own history (an `accepted` row, or an
 * intent whose send was attempted). A source that cannot be read refuses.
 */
export async function pendingScheduledBudget(input: {
  workspaceId: string
  id: string
}): Promise<Refusal | null> {
  try {
    const key = scheduledMarkerKey(input.id)
    const marked = (await distributedStore.getAll<number>([key]))[key] ?? null
    const pending = await adsChangeRepository.findPendingScheduled({
      workspaceId: input.workspaceId,
      network: "tiktok",
      objectKey: input.id,
      field: "dailyBudget",
    })
    if (marked === null && !pending) {
      return null
    }
    const untilMs = marked ?? pending?.effectiveAt?.getTime() ?? null
    const wait = untilMs ? Math.ceil((untilMs - Date.now()) / 1000) : 0
    return {
      code: "tooSoon",
      retryAfterSeconds: Math.max(SECONDS_PER_MINUTE, wait),
    }
  } catch (err) {
    logger.warn({ err }, "Ads change: scheduled budget fence unreadable")
    return UNREADABLE
  }
}

/** Takes the scheduled marker back: the send was refused before TikTok changed anything, or the applied budget is stored in the inventory. */
export async function unmarkScheduledBudget(id: string): Promise<void> {
  await distributedStore
    .delete(scheduledMarkerKey(id))
    .catch((err: unknown) => {
      logger.warn(
        { err, id },
        "Ads change: scheduled budget marker not removed",
      )
    })
}

/**
 * Whether any of the objects (ad groups, campaigns) has a budget change that is
 * not settled in the inventory: scheduled, or just written. A read that fails
 * is `unreadable`, never "none".
 */
export const pendingTiktokBudgetOf: NonNullable<
  AdsReportingAdapter<unknown>["pendingBudgetOf"]
> = async ({ workspaceId, ids }) => {
  try {
    const keys = ids.flatMap((id) => [
      scheduledMarkerKey(id),
      changedMarkerKey(id),
    ])
    const marked = await distributedStore.getAll<number>([...keys])
    if (keys.some((key) => marked[key] != null)) {
      return "pending"
    }
    for (const id of ids) {
      const pending = await adsChangeRepository.findPendingScheduled({
        workspaceId,
        network: "tiktok",
        objectKey: id,
        field: "dailyBudget",
      })
      if (pending) {
        return "pending"
      }
    }
    return "none"
  } catch (err) {
    logger.warn({ err }, "Ads change: pending budget fences unreadable")
    return "unreadable"
  }
}

/**
 * Leaves the marker of a daily budget about to be sent, until its time plus the
 * evidence window (a day when the time is not known). False: it could not be
 * written and nothing may be sent.
 */
export async function markScheduledBudget(
  id: string,
  effectiveAt: Date | null,
): Promise<boolean> {
  const until = effectiveAt?.getTime() ?? Date.now() + 24 * 60 * 60_000
  const ttlSeconds =
    Math.max(SECONDS_PER_MINUTE, Math.ceil((until - Date.now()) / 1000)) +
    SCHEDULED_EVIDENCE_SECONDS
  return await distributedStore
    .put(scheduledMarkerKey(id), until, ttlSeconds)
    .then(() => true)
    .catch((err: unknown) => {
      logger.warn({ err, id }, "Ads change: scheduled budget marker not stored")
      return false
    })
}

/** Leaves the short-lived marker of an immediate budget write about to be sent. False: it could not be written and nothing may be sent. */
export async function markBudgetChanged(id: string): Promise<boolean> {
  return await distributedStore
    .put(changedMarkerKey(id), Date.now(), BUDGET_CHANGED_SECONDS)
    .then(() => true)
    .catch((err: unknown) => {
      logger.warn({ err, id }, "Ads change: budget marker not stored")
      return false
    })
}
