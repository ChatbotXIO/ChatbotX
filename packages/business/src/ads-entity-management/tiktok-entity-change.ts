import {
  updateTiktokAdGroupBudget,
  updateTiktokCampaignBudget,
} from "@chatbotx.io/integration-tiktok-ads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import type {
  AdsEntityChangeRow,
  AdsEntityChangeWriter,
  AdsEntityLive,
  AdsEntityLiveReader,
} from "../ads-analytics/network-adapter"
import { chargeTiktokRequest } from "../ads-analytics/tiktok-read-quota"
import { logger } from "../logger"
import { bumpAfter } from "./change-slots"
import { valueOfLive } from "./entity-change-decision"
import {
  type EntityChangeCode,
  type EntityChangeField,
  publicFieldOf,
  requestedFieldOf,
} from "./entity-change-schema"
import type { RefusedCode } from "./refusal"
import { reserveObjectChange } from "./reservation"
import { readTiktokLive, refusedRead, type TiktokTarget } from "./tiktok-live"
import { resolveTiktokEntities } from "./tiktok-resolve"
import {
  markBudgetChanged,
  markScheduledBudget,
  pendingScheduledBudget,
  unmarkScheduledBudget,
} from "./tiktok-scheduled-budget"
import { outcomeOfSendError } from "./tiktok-status"
import { advertiserDayOf } from "./tiktok-time"

// `ads.updateEntity` (budget only) for TikTok: a campaign's `budget` through
// `/campaign/update/`, an ad group's through `/adgroup/budget/update/` (the
// ordinary ad group update is a full replacement and is never used, plan D6).
// Docs only, not checked on a real account; the fields still to check are
// listed in `integrations/tiktok-ads/src/apis/entity-write.ts`.

/** A daily ad group budget that was scheduled and still reads the old value this long after it should have started stays `unknown`. */
export const SCHEDULED_BUDGET_GRACE_MS = 6 * 60 * 60_000

type TargetResolution =
  | { state: "ok"; target: TiktokTarget }
  | { state: "refused"; refusal: RefusedCode }

/** The id resolved to one advertiser of the workspace's connection at a level a budget exists at; an Upgraded Smart+ object has its own endpoints and is `notSupported`. */
export async function resolveBudgetTarget(input: {
  workspaceId: string
  level: AdsLevel
  id: string
  adAccountId?: string
}): Promise<TargetResolution> {
  if (input.level === "ad") {
    return { state: "refused", refusal: { code: "notSupported" } }
  }
  const resolution = await resolveTiktokEntities({
    workspaceId: input.workspaceId,
    level: input.level,
    ids: [input.id],
  })
  const [owned] = resolution.owned
  if (!(owned && resolution.access)) {
    return {
      state: "refused",
      refusal: resolution.refused.get(input.id) ?? { code: "notFound" },
    }
  }
  if (owned.smartPlus) {
    return { state: "refused", refusal: { code: "notSupported" } }
  }
  if (input.adAccountId && owned.advertiserId !== input.adAccountId) {
    return { state: "refused", refusal: { code: "inventoryUnavailable" } }
  }
  return {
    state: "ok",
    target: { access: resolution.access, advertiserId: owned.advertiserId },
  }
}

/** The preview's and the recovery job's read of one object: the same resolution as the writer, nothing sent. */
export const readTiktokEntityLive: AdsEntityLiveReader = async (input) => {
  const resolved = await resolveBudgetTarget(input)
  if (resolved.state === "refused") {
    return refusedRead(resolved.refusal)
  }
  const read = await readTiktokLive(resolved.target, input.level, input.id)
  return read.state === "ok" ? { state: "ok", live: read.live } : read
}

const rejectedRow = (input: {
  id: string
  field: EntityChangeField
  period?: "daily" | "lifetime" | null
  code: EntityChangeCode
  adAccountId?: string | null
  before?: string | null
  retryAfterSeconds?: number
}): AdsEntityChangeRow => ({
  id: input.id,
  outcome: "rejected",
  field: publicFieldOf(input.field),
  historyField: input.field,
  period: input.period ?? null,
  adAccountId: input.adAccountId ?? null,
  before: input.before ?? null,
  after: null,
  code: input.code,
  ...(input.retryAfterSeconds === undefined
    ? {}
    : { retryAfterSeconds: input.retryAfterSeconds }),
})

const SECONDS_PER_MINUTE = 60

/** The lock window of the ad group budget endpoint (23:55-00:00 of the advertiser's day): the seconds to wait, else null; an unknown zone refuses. */
function lockRefusal(
  timezone: string | null,
  now: Date,
): { code: EntityChangeCode; retryAfterSeconds?: number } | null {
  const day = advertiserDayOf(timezone, now)
  if (!day) {
    return { code: "providerUnavailable" }
  }
  return day.isLocked
    ? {
        code: "tooSoon",
        retryAfterSeconds: Math.max(
          SECONDS_PER_MINUTE,
          Math.ceil((day.nextMidnight.getTime() - now.getTime()) / 1000),
        ),
      }
    : null
}

type SendResult =
  | { kind: "sent" }
  | { kind: "refused"; code: EntityChangeCode; retryAfterSeconds?: number }
  | { kind: "ambiguous" }

/** The budget call of the level, counted first; never retried. */
async function sendBudget(input: {
  target: TiktokTarget
  level: AdsLevel
  id: string
  period: "daily" | "lifetime"
  budget: number
}): Promise<SendResult> {
  const { access, advertiserId } = input.target
  const isCampaign = input.level === "campaign"
  const gate = {
    appId: access.appId,
    advertiserId,
    endpoint: isCampaign ? "campaign/update" : "adgroup/budget/update",
  }
  const charge = await chargeTiktokRequest(gate)
  if (!charge.allowed) {
    return {
      kind: "refused",
      code: "throttled",
      retryAfterSeconds: charge.retryAfterSeconds,
    }
  }
  try {
    if (isCampaign) {
      await updateTiktokCampaignBudget(access.accessToken, {
        advertiserId,
        campaignId: input.id,
        budget: input.budget,
      })
    } else {
      await updateTiktokAdGroupBudget(access.accessToken, {
        advertiserId,
        adGroupId: input.id,
        period: input.period,
        budget: input.budget,
      })
    }
    return { kind: "sent" }
  } catch (error) {
    const failure = await outcomeOfSendError(error, gate)
    return failure.kind === "refused"
      ? {
          kind: "refused",
          code: failure.refusal.code,
          ...(failure.refusal.retryAfterSeconds === undefined
            ? {}
            : { retryAfterSeconds: failure.refusal.retryAfterSeconds }),
        }
      : { kind: "ambiguous" }
  }
}

/**
 * `ads.updateEntity` for TikTok, the budget of a campaign or an ad group: the
 * object is resolved to the workspace's own advertiser, read live, the service
 * decides (stale, guard rails) on that read, the intent is stored, ONE send
 * runs under the object's slot, and the object is read back. A lifetime budget
 * and a campaign budget apply now; a daily ad group budget is scheduled by
 * TikTok for 00:00 the next day, so its answer is `accepted` with that time and
 * the reconciliation looks again then. Never retried; an unknown answer is
 * `unverified`.
 */
export const updateTiktokEntity: AdsEntityChangeWriter = async (
  input,
  { decide, prepared },
) => {
  const { level, id, change } = input
  const requested = requestedFieldOf(change)
  if (change.kind !== "budget") {
    return rejectedRow({ id, field: requested, code: "notSupported" })
  }
  const resolved = await resolveBudgetTarget({
    workspaceId: input.workspaceId,
    level,
    id,
  })
  if (resolved.state === "refused") {
    return rejectedRow({
      id,
      field: requested,
      code: resolved.refusal.code,
      retryAfterSeconds: resolved.refusal.retryAfterSeconds,
    })
  }
  const { target } = resolved
  const { advertiserId } = target
  const read = await readTiktokLive(target, level, id)
  if (read.state !== "ok") {
    return rejectedRow({
      id,
      field: requested,
      adAccountId: advertiserId,
      code: read.code,
      retryAfterSeconds: read.retryAfterSeconds,
    })
  }
  const known = (
    live: AdsEntityLive,
    field: EntityChangeField,
    before: string | null,
  ): RowBase => ({
    id,
    field,
    period: live.budget?.period ?? null,
    adAccountId: advertiserId,
    before,
  })
  // A daily ad group budget goes through the endpoint that is locked at the end of the day: refuse before anything is counted.
  const isScheduled = level === "adSet" && read.live.budget?.period === "daily"
  const earlyLock = isScheduled
    ? (lockRefusal(read.timezone, new Date()) ??
      (await pendingScheduledBudget({ workspaceId: input.workspaceId, id })))
    : null
  if (earlyLock) {
    return rejectedRow({
      ...known(read.live, requested, read.live.budget?.amount ?? null),
      ...earlyLock,
    })
  }
  const decision = await decide(read.live)
  const field = decision.field ?? requested
  const base = known(read.live, field, decision.before)
  if (decision.kind === "refuse") {
    return rejectedRow({
      ...base,
      code: decision.code,
      retryAfterSeconds: decision.retryAfterSeconds,
    })
  }
  if (decision.kind === "noop") {
    return {
      ...base,
      field: publicFieldOf(field),
      historyField: field,
      outcome: "unchanged",
      after: decision.before,
      observedAt: read.live.observedAt,
      inventory: read.live.inventory,
    }
  }
  const period = read.live.budget?.period ?? "daily"
  try {
    await bumpMutationGeneration("tiktok", advertiserId)
  } catch (err) {
    logger.warn({ err, advertiserId }, "Ads change: generation unavailable")
    return rejectedRow({ ...base, code: "providerUnavailable" })
  }
  try {
    return await sendUnderSlot({
      input,
      target,
      base,
      decision: { field, target: decision.target },
      period,
      isScheduled,
      decide,
      prepared,
    })
  } finally {
    await bumpAfter("tiktok", advertiserId)
  }
}

/** What every row of one change knows once the object was read. */
type RowBase = {
  id: string
  field: EntityChangeField
  period: "daily" | "lifetime" | null
  adAccountId: string
  before: string | null
}

type SendUnderSlotInput = {
  input: Parameters<AdsEntityChangeWriter>[0]
  target: TiktokTarget
  base: RowBase
  decision: { field: EntityChangeField; target: string }
  period: "daily" | "lifetime"
  isScheduled: boolean
  decide: Parameters<AdsEntityChangeWriter>[1]["decide"]
  prepared: Parameters<AdsEntityChangeWriter>[1]["prepared"]
}

/**
 * Takes the object's slot (so two of our writes never change it at once, freed
 * when the send is done: TikTok documents no minimum time between two
 * changes), reads and decides AGAIN under it, stores the intent, sends once.
 */
async function sendUnderSlot(
  context: SendUnderSlotInput,
): Promise<AdsEntityChangeRow> {
  const { input, target, base, decision, period, isScheduled } = context
  const { level, id } = input
  const { advertiserId } = target
  let reservation: Awaited<ReturnType<typeof reserveObjectChange>>
  try {
    reservation = await reserveObjectChange("tiktok", id)
  } catch (err) {
    logger.warn({ err, id }, "Ads change: slot unavailable")
    return rejectedRow({ ...base, code: "providerUnavailable" })
  }
  if (reservation.kind === "busy") {
    return rejectedRow({
      ...base,
      code: "tooSoon",
      retryAfterSeconds: reservation.retryAfterSeconds,
    })
  }
  let scheduledFor: Date | null = null
  let sent: SendResult = { kind: "ambiguous" }
  let refusedBeforeSend: AdsEntityChangeRow | null = null
  try {
    const again = await readTiktokLive(target, level, id)
    if (again.state === "ok") {
      const now = new Date()
      const lock = isScheduled
        ? (lockRefusal(again.timezone, now) ??
          (await pendingScheduledBudget({
            workspaceId: input.workspaceId,
            id,
          })))
        : null
      const second = lock ? null : await context.decide(again.live)
      if (lock || second?.kind === "refuse") {
        refusedBeforeSend = rejectedRow({
          ...base,
          code:
            lock?.code ?? (second?.kind === "refuse" ? second.code : "stale"),
          retryAfterSeconds:
            lock?.retryAfterSeconds ??
            (second?.kind === "refuse" ? second.retryAfterSeconds : undefined),
        })
      } else if (
        second?.kind !== "send" ||
        second.target !== decision.target ||
        second.field !== decision.field
      ) {
        // The object moved since the first read (our own writer, or the network's own tool).
        refusedBeforeSend = rejectedRow({ ...base, code: "stale" })
      } else if (
        await context.prepared({
          adAccountId: advertiserId,
          field: second.field,
          before: second.before,
          target: second.target,
        })
      ) {
        scheduledFor = isScheduled
          ? (advertiserDayOf(again.timezone, now)?.nextMidnight ?? null)
          : null
        // The fence is left BEFORE the send (a process that dies after TikTok took the budget must not leave it open) and taken back on a definite refusal.
        const isFenced = isScheduled
          ? await markScheduledBudget(id, scheduledFor)
          : await markBudgetChanged(id)
        if (isFenced) {
          sent = await sendBudget({
            target,
            level,
            id,
            period,
            budget: Number(decision.target),
          })
        } else {
          // A fence that cannot be left stops the change: nothing was sent.
          refusedBeforeSend = rejectedRow({
            ...base,
            code: "providerUnavailable",
          })
        }
      } else {
        refusedBeforeSend = rejectedRow({
          ...base,
          code: "providerUnavailable",
        })
      }
    } else {
      refusedBeforeSend = rejectedRow({
        ...base,
        code: again.code,
        retryAfterSeconds: again.retryAfterSeconds,
      })
    }
  } catch (err) {
    logger.warn({ err, id }, "Ads change: recheck failed; not sent")
    refusedBeforeSend = rejectedRow({ ...base, code: "providerUnavailable" })
  } finally {
    if (isScheduled && sent.kind === "refused") {
      await unmarkScheduledBudget(id)
    }
    await reservation.release().catch(() => undefined)
  }
  if (refusedBeforeSend) {
    return refusedBeforeSend
  }
  if (sent.kind === "refused") {
    return rejectedRow({
      ...base,
      code: sent.code,
      retryAfterSeconds: sent.retryAfterSeconds,
    })
  }
  if (sent.kind === "ambiguous" && isScheduled && scheduledFor) {
    // The send may have scheduled the budget: no read can say before its time. It stays pending (history `accepted` with its time), the fence holds, and the reconciliation reads it back then.
    return {
      ...base,
      field: publicFieldOf(decision.field),
      historyField: decision.field,
      outcome: "unverified",
      after: null,
      code: "writeUnconfirmed",
      effectiveAt: scheduledFor.toISOString(),
    }
  }
  if (sent.kind === "sent" && isScheduled && scheduledFor) {
    return {
      ...base,
      field: publicFieldOf(decision.field),
      historyField: decision.field,
      outcome: "accepted",
      after: null,
      effectiveAt: scheduledFor.toISOString(),
    }
  }
  return await rowAfterSend({
    base,
    target,
    level,
    field: decision.field,
    wanted: decision.target,
    wasSent: sent.kind === "sent",
  })
}

async function rowAfterSend(input: {
  base: RowBase
  target: TiktokTarget
  level: AdsLevel
  field: EntityChangeField
  wanted: string
  wasSent: boolean
}): Promise<AdsEntityChangeRow> {
  const { base, field, wanted, wasSent } = input
  const shared = {
    ...base,
    field: publicFieldOf(field),
    historyField: field,
  }
  const back = await readTiktokLive(input.target, input.level, base.id)
  if (back.state !== "ok") {
    return {
      ...shared,
      outcome: "unverified",
      after: null,
      code: wasSent ? "readBackFailed" : "writeUnconfirmed",
    }
  }
  const after = valueOfLive(back.live, field)
  const read = {
    observedAt: back.live.observedAt,
    inventory: back.live.inventory,
  }
  if (wasSent && after === wanted) {
    return { ...shared, outcome: "updated", after, ...read }
  }
  return {
    ...shared,
    outcome: "unverified",
    after,
    code: "writeUnconfirmed",
    atTarget: after === wanted,
    ...read,
  }
}
