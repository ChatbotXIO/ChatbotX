import {
  listAccountAdSets,
  listAccountCampaigns,
  listAdsByIds,
  META_REMOVE_SPEND_CAP_VALUE,
  type MetaObjectFieldUpdate,
  metaCurrencyDecimals,
  metaMajorToMinor,
  updateObjectFields,
} from "@chatbotx.io/integration-facebook-ads"
import {
  type ReadResult,
  type ReadScope,
  readThroughCandidates,
} from "../ads-analytics/ad-performance-report-reads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import type {
  AdsEntityChangeRow,
  AdsEntityChangeWriter,
  AdsEntityLive,
  AdsEntityLiveReader,
} from "../ads-analytics/network-adapter"
import { parseMetaTime } from "../ads-sync/adapters/meta"
import { toDecimalString } from "../ads-sync/status-map"
import { logger } from "../logger"
import { valueOfLive } from "./entity-change-decision"
import {
  type EntityChange,
  type EntityChangeCode,
  type EntityChangeField,
  normalizeScheduleTime,
  publicFieldOf,
  requestedFieldOf,
} from "./entity-change-schema"
import { codeOfReadFailure, resolveMetaEntities } from "./meta-resolve"
import {
  metaInventoryStatusFields,
  reserveAndSend,
  type SendOutcome,
} from "./meta-status"
import { OBJECT_CHANGE_INTERVAL_SECONDS } from "./reservation"
import {
  activeDaysLeft,
  budgetFloor,
  formatAmount,
  parseAmount,
} from "./spend-guard"
import { chargeMetaPoints, META_READ_POINTS } from "./write-admission"

const TRAILING_Z = /Z$/
/** Meta: lowering a budget keeps it at least 10% above what is spent (Ad Set reference, Updating remarks). */
const FLOOR_PERCENT_ABOVE_SPEND = 10

type RawObject = {
  name: string | null
  configuredStatus: string | null
  effectiveStatus: string | null
  budget: {
    period: "daily" | "lifetime"
    amountMinor: number
    remainingMinor: number | null
  } | null
  spendCapMinor?: number | null
  startTime?: string | null
  endTime?: string | null
  bidAmountMinor?: number | null
  bidStrategy?: string | null
  /** Ad set without a budget of its own: the campaign's budget (null: none), or `unknown` when the campaign was not found. */
  parentBudget?: RawObject["budget"] | "unknown"
}

type LiveRead =
  | { state: "ok"; live: AdsEntityLive }
  | { state: "refused"; code: EntityChangeCode; retryAfterSeconds?: number }

/** One object as Meta lists it now: ads by id, campaigns and ad sets from the account's list (no confirmed by-id filter there). Null when a complete list does not have it. */
async function readRaw(
  scope: ReadScope,
  level: AdsLevel,
  id: string,
): Promise<ReadResult<{ raw: RawObject | null; complete: boolean }>> {
  await chargeMetaPoints({
    adAccountId: scope.adAccountId,
    points: META_READ_POINTS,
    enforce: false,
  })
  const read = await readThroughCandidates(scope, {
    businessUseCase: "ads_management",
    read: async (accessToken, shouldStop) => {
      const adAccountId = scope.adAccountId
      if (level === "ad") {
        const [ad] = await listAdsByIds({
          accessToken,
          adAccountId,
          adIds: [id],
          shouldStop,
        })
        return {
          raw: ad
            ? ({
                name: ad.name ?? null,
                configuredStatus: ad.status ?? null,
                effectiveStatus: ad.effective_status ?? null,
                budget: null,
              } satisfies RawObject)
            : null,
          complete: true,
        }
      }
      const list = await (level === "campaign"
        ? listAccountCampaigns({ accessToken, adAccountId, shouldStop })
        : listAccountAdSets({ accessToken, adAccountId, shouldStop }))
      const found = (
        list.data as (RawObject & { id: string; campaignId?: string | null })[]
      ).find((row) => row.id === id)
      if (found && level === "adSet" && !(found.bidStrategy && found.budget)) {
        // With campaign budget optimization the strategy and the budget are the campaign's, not the ad set's.
        const campaigns = await listAccountCampaigns({
          accessToken,
          adAccountId,
          shouldStop,
        })
        const parent = campaigns.data.find((row) => row.id === found.campaignId)
        found.bidStrategy = found.bidStrategy || (parent?.bidStrategy ?? null)
        if (!found.budget) {
          found.parentBudget = parent ? parent.budget : "unknown"
        }
      }
      return { raw: found ?? null, complete: !list.truncated }
    },
  })
  return read
}

const amountOf = (minor: number, decimals: number): string =>
  toDecimalString(minor, decimals)

/** A lifetime budget's spend: its amount minus what remains (null when either is unknown). */
function lifetimeSpent(
  budget: AdsEntityLive["budget"],
  decimals: number,
): string | null {
  if (budget?.period !== "lifetime" || budget.remaining === null) {
    return null
  }
  const total = parseAmount(budget.amount, decimals)
  const remaining = parseAmount(budget.remaining, decimals)
  return total === null || remaining === null || remaining > total
    ? null
    : formatAmount(total - remaining, decimals)
}

/** A time as the live read states it: UTC to the second, null when Meta sent none. */
const scheduleText = (date: Date | null): string | null =>
  date === null ? null : normalizeScheduleTime(date.toISOString())

function liveOf(input: {
  raw: RawObject
  level: AdsLevel
  adAccountId: string
  currency: string
  observedAt: Date
}): AdsEntityLive {
  const { raw, level, adAccountId, currency, observedAt } = input
  const decimals = metaCurrencyDecimals(currency)
  const budget = raw.budget
    ? {
        period: raw.budget.period,
        amount: amountOf(raw.budget.amountMinor, decimals),
        remaining:
          raw.budget.remainingMinor === null
            ? null
            : amountOf(raw.budget.remainingMinor, decimals),
      }
    : null
  const spendCap =
    level === "campaign" && raw.spendCapMinor
      ? amountOf(raw.spendCapMinor, decimals)
      : null
  const parent = level === "adSet" && !raw.budget ? raw.parentBudget : undefined
  const inheritedBudget: AdsEntityLive["inheritedBudget"] =
    parent === undefined || parent === null || parent === "unknown"
      ? (parent ?? null)
      : {
          period: parent.period,
          amount: amountOf(parent.amountMinor, decimals),
          remaining:
            parent.remainingMinor === null
              ? null
              : amountOf(parent.remainingMinor, decimals),
        }
  const endAt = parseMetaTime(raw.endTime ?? null)
  const startAt = parseMetaTime(raw.startTime ?? null)
  const bidAmount =
    level === "adSet" && raw.bidAmountMinor
      ? amountOf(raw.bidAmountMinor, decimals)
      : null
  const spent = lifetimeSpent(budget, decimals)
  const statusFields = metaInventoryStatusFields({
    configuredStatus: raw.configuredStatus,
    effectiveStatus: raw.effectiveStatus,
  })
  const budgetColumns =
    level === "ad"
      ? {}
      : {
          dailyBudget: budget?.period === "daily" ? budget.amount : null,
          lifetimeBudget: budget?.period === "lifetime" ? budget.amount : null,
        }
  return {
    adAccountId,
    currency,
    decimals,
    name: raw.name,
    configuredStatus: raw.configuredStatus ?? null,
    budget,
    inheritedBudget,
    spendCap,
    schedule:
      level === "adSet"
        ? { startAt: scheduleText(startAt), endAt: scheduleText(endAt) }
        : { startAt: null, endAt: null },
    bid: {
      amount: bidAmount,
      strategy: level === "adSet" ? (raw.bidStrategy ?? null) : null,
    },
    minimumBudget:
      budget?.period === "lifetime"
        ? budgetFloor({
            decimals,
            budget: budget.amount,
            remaining: budget.remaining,
            percentAboveSpend: FLOOR_PERCENT_ABOVE_SPEND,
          })
        : null,
    spent,
    daysLeft:
      budget?.period === "lifetime" && endAt
        ? activeDaysLeft({
            startMs: startAt?.getTime() ?? null,
            endMs: endAt.getTime(),
            nowMs: Date.now(),
          })
        : null,
    observedAt,
    inventory: {
      name: raw.name,
      ...statusFields,
      ...budgetColumns,
      ...(level === "campaign" ? { spendCap } : {}),
      ...(level === "adSet"
        ? {
            startAt,
            endAt,
            bidAmount,
          }
        : {}),
    },
  }
}

export async function readLive(
  resolved: {
    scope: ReadScope
    account: { id: string; currency: string }
  },
  level: AdsLevel,
  id: string,
): Promise<LiveRead> {
  const observedAt = new Date()
  const read = await readRaw(resolved.scope, level, id)
  if (read.status !== "ok") {
    return { state: "refused", ...codeOfReadFailure(read) }
  }
  if (!read.value.raw) {
    return {
      state: "refused",
      code: read.value.complete ? "notFound" : "inventoryUnavailable",
    }
  }
  return {
    state: "ok",
    live: liveOf({
      raw: read.value.raw,
      level,
      adAccountId: resolved.account.id,
      currency: resolved.account.currency,
      observedAt,
    }),
  }
}

/** The normalised UTC text (`2026-12-30T03:00:00Z`) as Meta's examples spell an ISO-8601 time (`...+0000`). */
const metaTimeOf = (target: string): string =>
  target.replace(TRAILING_Z, "+0000")

const updateOf = (
  change: EntityChange,
  live: AdsEntityLive,
  target: string,
): MetaObjectFieldUpdate | null => {
  if (change.kind === "rename") {
    return { name: target }
  }
  if (change.kind === "removeSpendCap") {
    return { spend_cap: META_REMOVE_SPEND_CAP_VALUE }
  }
  if (change.kind === "schedule") {
    return change.edge === "start"
      ? { start_time: metaTimeOf(target) }
      : { end_time: metaTimeOf(target) }
  }
  const minor = metaMajorToMinor(target, live.currency)
  if (minor === null) {
    return null
  }
  if (change.kind === "spendCap") {
    return { spend_cap: String(minor) }
  }
  if (change.kind === "bid") {
    return { bid_amount: String(minor) }
  }
  return live.budget?.period === "lifetime"
    ? { lifetime_budget: String(minor) }
    : { daily_budget: String(minor) }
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

/**
 * `ads.updateEntity` for Meta (`POST /<id>` with `name`, `daily_budget` /
 * `lifetime_budget` or `spend_cap`, amounts in the account currency's minor
 * units): the object is resolved to the workspace's own account at the level,
 * read live, the service decides (stale, floor, guard rails) on that read, the
 * intent is stored, ONE send runs under the object's 30 s slot, and the object
 * is read back. Never retried; an unknown answer is `unverified`.
 */
export const updateMetaEntity: AdsEntityChangeWriter = async (
  input,
  { decide, prepared },
) => {
  const { level, id, change } = input
  const requested = requestedFieldOf(change)
  const resolution = await resolveMetaEntities({
    workspaceId: input.workspaceId,
    level,
    ids: [id],
  })
  const resolved = resolution.resolved.get(id)
  if (!resolved) {
    return rejectedRow({
      id,
      field: requested,
      code: resolution.refused.get(id) ?? "notFound",
    })
  }
  const adAccountId = resolved.account.id
  const read = await readLive(resolved, level, id)
  if (read.state !== "ok") {
    return rejectedRow({ id, field: requested, adAccountId, ...read })
  }
  const decision = await decide(read.live)
  const field = decision.field ?? requested
  const known = {
    id,
    field,
    period: read.live.budget?.period ?? null,
    adAccountId,
    before: decision.before,
  }
  if (decision.kind === "refuse") {
    return rejectedRow({
      ...known,
      code: decision.code,
      retryAfterSeconds: decision.retryAfterSeconds,
    })
  }
  if (decision.kind === "noop") {
    return {
      ...known,
      field: publicFieldOf(field),
      historyField: field,
      outcome: "unchanged",
      after: decision.before,
      observedAt: read.live.observedAt,
      inventory: read.live.inventory,
    }
  }
  const update = updateOf(change, read.live, decision.target)
  if (!update) {
    return rejectedRow({ ...known, code: "invalidAmount" })
  }
  try {
    await bumpMutationGeneration("meta", adAccountId)
  } catch (err) {
    logger.warn({ err, adAccountId }, "Ads change: generation unavailable")
    return rejectedRow({ ...known, code: "providerUnavailable" })
  }
  try {
    const outcome = await reserveAndSend(
      resolved.scope,
      id,
      (accessToken) =>
        updateObjectFields({ accessToken, objectId: id, update }),
      // With the slot held the object is read again and decided again: our own
      // writers are serialised by the slot, so a second change never decides on
      // a value the first one is changing. Only then is the intent stored.
      () =>
        recheckBeforeSend({
          resolved,
          level,
          id,
          decide,
          prepared,
          intent: { field, target: decision.target, adAccountId },
        }),
    )
    if (outcome.kind === "refused") {
      return rejectedRow({
        ...known,
        code: outcome.code,
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
    }
    return await rowAfterSend({
      ...known,
      resolved,
      level,
      target: decision.target,
      wasSent: outcome.kind === "sent",
    })
  } finally {
    try {
      await bumpMutationGeneration("meta", adAccountId)
    } catch (err) {
      logger.error({ err, adAccountId }, "Ads change: generation not moved")
    }
  }
}

/** Runs with the slot held: read live again, decide again, store the intent. A refusal sends nothing and never throws. */
async function recheckBeforeSend(input: {
  resolved: Parameters<typeof readLive>[0]
  level: AdsLevel
  id: string
  decide: Parameters<AdsEntityChangeWriter>[1]["decide"]
  prepared: Parameters<AdsEntityChangeWriter>[1]["prepared"]
  intent: { field: EntityChangeField; target: string; adAccountId: string }
}): Promise<Extract<
  SendOutcome<EntityChangeCode>,
  { kind: "refused" }
> | null> {
  const refused = (
    code: EntityChangeCode,
    retryAfterSeconds?: number,
  ): Extract<SendOutcome<EntityChangeCode>, { kind: "refused" }> => ({
    kind: "refused",
    code,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    releasable: true,
  })
  try {
    const again = await readLive(input.resolved, input.level, input.id)
    if (again.state !== "ok") {
      return refused(again.code, again.retryAfterSeconds)
    }
    const decision = await input.decide(again.live)
    if (decision.kind === "refuse") {
      return refused(decision.code, decision.retryAfterSeconds)
    }
    if (
      decision.kind === "noop" ||
      decision.target !== input.intent.target ||
      decision.field !== input.intent.field
    ) {
      // The object moved since the first read (our own writer, or the network's own tool).
      return refused("stale")
    }
    const isPrepared = await input.prepared({
      adAccountId: input.intent.adAccountId,
      field: decision.field,
      before: decision.before,
      target: decision.target,
    })
    return isPrepared ? null : refused("providerUnavailable")
  } catch (err) {
    logger.warn({ err, id: input.id }, "Ads change: recheck failed; not sent")
    return refused("providerUnavailable")
  }
}

async function rowAfterSend(input: {
  id: string
  field: EntityChangeField
  period: "daily" | "lifetime" | null
  adAccountId: string
  before: string | null
  resolved: Parameters<typeof readLive>[0]
  level: AdsLevel
  target: string
  wasSent: boolean
}): Promise<AdsEntityChangeRow> {
  const { id, field, adAccountId, before, target, wasSent } = input
  const shared = {
    id,
    field: publicFieldOf(field),
    historyField: field,
    period: input.period,
    adAccountId,
    before,
    retryAfterSeconds: OBJECT_CHANGE_INTERVAL_SECONDS,
  }
  const back = await readLive(input.resolved, input.level, id)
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
  if (wasSent && after === target) {
    return { ...shared, outcome: "updated", after, ...read }
  }
  return {
    ...shared,
    outcome: "unverified",
    after,
    code: "writeUnconfirmed",
    atTarget: after === target,
    ...read,
  }
}

/** The preview's and the recovery job's read of one object: the same resolution as the writer, nothing sent. */
export const readMetaEntityLive: AdsEntityLiveReader = async (input) => {
  const resolution = await resolveMetaEntities({
    workspaceId: input.workspaceId,
    level: input.level,
    ids: [input.id],
    adAccountId: input.adAccountId,
  })
  const resolved = resolution.resolved.get(input.id)
  return resolved
    ? await readLive(resolved, input.level, input.id)
    : {
        state: "refused",
        code: resolution.refused.get(input.id) ?? "notFound",
      }
}
