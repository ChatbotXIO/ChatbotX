import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import type {
  AdsEntityChangeDecision,
  AdsEntityLive,
} from "../ads-analytics/network-adapter"
import type { RaiseCheck } from "./activation"
import {
  type EntityChange,
  type EntityChangeCode,
  type EntityChangeField,
  NO_END_TIME,
  NO_SPEND_CAP,
  normalizeScheduleTime,
} from "./entity-change-schema"
import {
  activeDaysLeft,
  formatAmount,
  judgeBid,
  judgeBudget,
  judgeSpendCap,
  parseAmount,
  SPEND_COMPARISON_WINDOW_MS,
  type SpendGuardSettings,
} from "./spend-guard"

export type SpendWarningKind = "overRatio" | "overRatioOfDayAgo" | "capRemoved"

export type ChangeContext = {
  workspaceId: string
  network: string
  level: AdsLevel
  id: string
  change: EntityChange
  /** The value the caller saw; compared with the live one when given. */
  expected?: string
  /** The field the preview decided (a budget's kind): another one now is `stale`. */
  previewedField?: EntityChangeField
  settings: SpendGuardSettings
  /**
   * The 24-hour ledger's verdict on a raise. Given by the service, not imported:
   * the network adapters import this module and the ledger imports the adapters.
   */
  checkRaise?: (raise: RaiseCheck) => Promise<EntityChangeCode | null>
}

type Verdict = {
  refused: EntityChangeCode | null
  warnings: SpendWarningKind[]
  /** What the apply counts in the 24-hour ledger when it sends (a change that can raise the daily spend of an object that is on). */
  raise?: RaiseCheck
}

export type ChangeEvaluation = {
  decision: AdsEntityChangeDecision
  warnings: SpendWarningKind[]
  raise: RaiseCheck | null
}

/** The value of a field as history stores it: the name, a decimal amount of that budget kind, `none` for no spend cap. */
export function valueOfLive(
  live: AdsEntityLive,
  field: EntityChangeField,
): string | null {
  switch (field) {
    case "name":
      return live.name
    case "budget":
      return live.budget?.amount ?? null
    case "dailyBudget":
      return live.budget?.period === "daily" ? live.budget.amount : null
    case "lifetimeBudget":
      return live.budget?.period === "lifetime" ? live.budget.amount : null
    case "spendCap":
      return live.spendCap ?? NO_SPEND_CAP
    case "startTime":
      return live.schedule.startAt
    case "endTime":
      return live.schedule.endAt ?? NO_END_TIME
    case "bidAmount":
      return live.bid.amount
    default:
      return field satisfies never
  }
}

/** The same amount in two spellings (`100`, `100.00`) is the same value; any other text must match exactly. */
function isSameValue(
  a: string | null,
  b: string | null,
  decimals: number,
  field: EntityChangeField,
) {
  // A name is text, never a number: "001" is not "1".
  if (a === null || b === null || field === "name") {
    return a === b
  }
  // Times are stored as UTC text to the second, so equal instants are equal text.
  if (field === "startTime" || field === "endTime") {
    return a === b
  }
  const left = parseAmount(a, decimals)
  const right = parseAmount(b, decimals)
  return left !== null && right !== null ? left === right : a === b
}

/** The value the object held 24 hours ago per our own history (its oldest sent change's `expected`), else null. */
async function valueDayAgo(
  ctx: ChangeContext,
  field: EntityChangeField,
): Promise<string | null> {
  const first = await adsChangeRepository.findFirstSentSince({
    workspaceId: ctx.workspaceId,
    network: ctx.network,
    objectKey: ctx.id,
    field,
    since: new Date(Date.now() - SPEND_COMPARISON_WINDOW_MS),
  })
  return first?.expected ?? null
}

/** Bid strategies whose `bid_amount` is a cap or a target cost (Ad Set reference): the only ones whose amount we change. */
const BID_AMOUNT_STRATEGIES: readonly string[] = [
  "LOWEST_COST_WITH_BID_CAP",
  "COST_CAP",
]

/**
 * A schedule change on the live read. The start can only move while the ad set
 * has not started (the reference is silent on a started one; refusing is the
 * safe reading), both edges must lie in the future and the end after the start.
 */
function judgeSchedule(
  change: Extract<EntityChange, { kind: "schedule" }>,
  live: AdsEntityLive,
  target: string,
  settings: SpendGuardSettings,
): EntityChangeCode | null {
  const now = Date.now()
  const { startAt, endAt } = live.schedule
  const startTime = startAt === null ? null : Date.parse(startAt)
  const endTime = endAt === null ? null : Date.parse(endAt)
  const targetTime = Date.parse(target)
  if (change.edge === "start") {
    if (startTime === null) {
      return "inventoryUnavailable"
    }
    if (startTime <= now) {
      return "alreadyStarted"
    }
    if (targetTime <= now) {
      return "scheduleInPast"
    }
    if (endTime !== null && targetTime >= endTime) {
      return "scheduleOrder"
    }
    return maximumAfterSchedule(live, settings, targetTime, endTime)
  }
  if (targetTime <= now) {
    return "scheduleInPast"
  }
  if (startTime !== null && targetTime <= startTime) {
    return "scheduleOrder"
  }
  return maximumAfterSchedule(live, settings, startTime, targetTime)
}

/**
 * A lifetime budget over a shorter run is a higher daily rate: the enforced
 * maximum is judged again with the proposed run. An ad set with no budget of
 * its own is judged by its campaign's budget (every ad set of the campaign
 * shares it, so the check is conservative); a campaign that could not be read
 * is `maximumUnverifiable` when a maximum is set. A missing budget is never
 * read as "no lifetime budget".
 */
function maximumAfterSchedule(
  live: AdsEntityLive,
  settings: SpendGuardSettings,
  startMs: number | null,
  endMs: number | null,
): EntityChangeCode | null {
  const budget = live.budget ?? live.inheritedBudget
  const judge = (input: {
    period: "daily" | "lifetime"
    amount: string
    spent: string | null
    daysLeft: number | null
  }) =>
    judgeBudget({
      currency: live.currency,
      decimals: live.decimals,
      period: input.period,
      current: input.amount,
      dayAgo: null,
      target: input.amount,
      daysLeft: input.daysLeft,
      spent: input.spent,
      settings,
    }).refused
  // No known end: the daily rate cannot be told, which the maximum treats as unverifiable.
  const daysLeft =
    endMs === null
      ? null
      : activeDaysLeft({ startMs, endMs, nowMs: Date.now() })
  if (budget === "unknown") {
    return judge({
      period: "lifetime",
      amount: "0",
      spent: null,
      daysLeft: null,
    })
  }
  if (budget?.period !== "lifetime") {
    return null
  }
  const spent =
    live.budget === null ? spentOf(budget, live.decimals) : live.spent
  return judge({ period: "lifetime", amount: budget.amount, spent, daysLeft })
}

/**
 * A schedule change moves the daily rate of a lifetime budget (its own, or its
 * campaign's under campaign budget optimization): the proposal the ledger
 * judges. Null when no lifetime budget is known (the maximum check above
 * refused or passed that case).
 */
function scheduleRaise(
  ctx: ChangeContext,
  live: AdsEntityLive,
  change: Extract<EntityChange, { kind: "schedule" }>,
  target: string,
): RaiseCheck | undefined {
  const budget = live.budget ?? live.inheritedBudget
  if (budget === null || budget === "unknown" || budget.period !== "lifetime") {
    return
  }
  const targetMs = Date.parse(target)
  const startMs = live.schedule.startAt
    ? Date.parse(live.schedule.startAt)
    : null
  const endMs = live.schedule.endAt ? Date.parse(live.schedule.endAt) : null
  const nowMs = Date.now()
  const daysLeftOf = (start: number | null, end: number | null) =>
    end === null ? null : activeDaysLeft({ startMs: start, endMs: end, nowMs })
  const spent =
    live.budget === null ? spentOf(budget, live.decimals) : live.spent
  const base = { period: "lifetime", amount: budget.amount, spent } as const
  return {
    workspaceId: ctx.workspaceId,
    network: ctx.network as ContactActivityAdProvider,
    level: "adSet",
    id: ctx.id,
    currency: live.currency,
    decimals: live.decimals,
    holder: live.budget === null ? "campaign" : "self",
    adAccountKey: live.adAccountId,
    liveStatus: live.configuredStatus,
    current: { ...base, daysLeft: daysLeftOf(startMs, endMs) },
    proposed: {
      ...base,
      daysLeft:
        change.edge === "start"
          ? daysLeftOf(targetMs, endMs)
          : daysLeftOf(startMs, targetMs),
    },
  }
}

/** What a lifetime budget has spent (amount minus what remains); null when unknown. */
function spentOf(
  budget: { amount: string; remaining: string | null },
  decimals: number,
): string | null {
  const total = parseAmount(budget.amount, decimals)
  const remaining =
    budget.remaining === null ? null : parseAmount(budget.remaining, decimals)
  return total === null || remaining === null || remaining > total
    ? null
    : formatAmount(total - remaining, decimals)
}

/**
 * What to do with one change given the object as the network shows it now.
 * Order of refusals: not applicable here, invalid amount, stale, nothing to
 * do, the network's floor, the enforced maximum. Spend warnings are returned
 * beside a `send` decision (the caller needs a confirmation for them). Pure
 * apart from the 24-hour history read; no network call.
 */
export async function evaluateChange(
  ctx: ChangeContext,
  live: AdsEntityLive,
): Promise<ChangeEvaluation> {
  const { change, level } = ctx
  const { decimals } = live
  const refuse = (
    code: EntityChangeCode,
    before: string | null,
    field?: EntityChangeField,
  ): ChangeEvaluation => ({
    decision: { kind: "refuse", code, before, ...(field ? { field } : {}) },
    warnings: [],
    raise: null,
  })
  const isStale = (before: string | null, field: EntityChangeField) =>
    (ctx.expected !== undefined &&
      !isSameValue(ctx.expected, before, decimals, field)) ||
    (ctx.previewedField !== undefined && ctx.previewedField !== field)
  const settle = async (
    field: EntityChangeField,
    before: string | null,
    target: string,
    judge: () => Verdict | Promise<Verdict>,
  ): Promise<ChangeEvaluation> => {
    if (isStale(before, field)) {
      return refuse("stale", before, field)
    }
    if (isSameValue(before, target, decimals, field)) {
      return {
        decision: { kind: "noop", field, before },
        warnings: [],
        raise: null,
      }
    }
    const verdict = await judge()
    // The per-object rules passed: a raise is also held against the 24-hour ledger (the preview and the apply ask the same question).
    const refused =
      verdict.refused ??
      (verdict.raise ? ((await ctx.checkRaise?.(verdict.raise)) ?? null) : null)
    return refused
      ? refuse(refused, before, field)
      : {
          decision: { kind: "send", field, before, target },
          warnings: verdict.warnings,
          raise: verdict.raise ?? null,
        }
  }
  const noJudgement = (): Verdict => ({ refused: null, warnings: [] })

  if (change.kind === "rename") {
    return await settle("name", live.name, change.name, noJudgement)
  }
  if (change.kind === "budget") {
    if (level === "ad") {
      return refuse("notSupported", null)
    }
    if (!live.budget) {
      return refuse(
        level === "campaign" ? "budgetOnAdSets" : "budgetOnCampaign",
        null,
      )
    }
    const { budget } = live
    const field = budget.period === "daily" ? "dailyBudget" : "lifetimeBudget"
    const units = parseAmount(change.amount, decimals)
    if (units === null || units === 0n) {
      return refuse("invalidAmount", budget.amount, field)
    }
    const target = formatAmount(units, decimals)
    return await settle(field, budget.amount, target, async () => {
      const lowering = units < (parseAmount(budget.amount, decimals) ?? 0n)
      const minimum =
        live.minimumBudget === null
          ? null
          : parseAmount(live.minimumBudget, decimals)
      if (lowering && minimum !== null && units < minimum) {
        return { refused: "belowSpendFloor", warnings: [] }
      }
      const verdict = judgeBudget({
        currency: live.currency,
        decimals,
        period: budget.period,
        current: budget.amount,
        dayAgo: await valueDayAgo(ctx, field),
        target,
        daysLeft: live.daysLeft,
        spent: live.spent,
        settings: ctx.settings,
      })
      const current = {
        period: budget.period,
        amount: budget.amount,
        daysLeft: live.daysLeft,
        spent: live.spent,
      }
      return {
        refused: verdict.refused,
        warnings: verdict.warnings,
        raise: {
          workspaceId: ctx.workspaceId,
          network: ctx.network as ContactActivityAdProvider,
          level,
          id: ctx.id,
          currency: live.currency,
          decimals,
          holder: "self",
          adAccountKey: live.adAccountId,
          liveStatus: live.configuredStatus,
          current,
          proposed: { ...current, amount: target },
        },
      }
    })
  }
  if (change.kind === "schedule") {
    if (level !== "adSet") {
      return refuse("notSupported", null)
    }
    const field = change.edge === "start" ? "startTime" : "endTime"
    const before = valueOfLive(live, field)
    const target = normalizeScheduleTime(change.at)
    if (target === null) {
      return refuse("invalidAmount", before, field)
    }
    return await settle(field, before, target, () => ({
      refused: judgeSchedule(change, live, target, ctx.settings),
      warnings: [],
      raise: scheduleRaise(ctx, live, change, target),
    }))
  }
  if (change.kind === "bid") {
    if (level !== "adSet") {
      return refuse("notSupported", null)
    }
    const before = live.bid.amount
    const isCapped =
      live.bid.strategy !== null &&
      BID_AMOUNT_STRATEGIES.includes(live.bid.strategy)
    if (before === null || !isCapped) {
      return refuse("bidNotApplicable", before, "bidAmount")
    }
    const units = parseAmount(change.amount, decimals)
    if (units === null || units === 0n) {
      return refuse("invalidAmount", before, "bidAmount")
    }
    const target = formatAmount(units, decimals)
    return await settle("bidAmount", before, target, async () => ({
      refused: null,
      warnings: judgeBid({
        decimals,
        current: before,
        dayAgo: await valueDayAgo(ctx, "bidAmount"),
        target,
        settings: ctx.settings,
      }),
    }))
  }
  // Spend cap: a campaign's own total.
  if (level !== "campaign") {
    return refuse("notSupported", null)
  }
  const before = live.spendCap ?? NO_SPEND_CAP
  if (change.kind === "removeSpendCap") {
    return await settle("spendCap", before, NO_SPEND_CAP, () => ({
      refused: null,
      warnings: ["capRemoved"],
    }))
  }
  const units = parseAmount(change.amount, decimals)
  if (units === null || units === 0n) {
    return refuse("invalidAmount", before, "spendCap")
  }
  const target = formatAmount(units, decimals)
  return await settle("spendCap", before, target, () => {
    const judged = judgeSpendCap({
      decimals,
      current: live.spendCap,
      target,
      settings: ctx.settings,
    })
    return {
      refused: null,
      warnings: judged === "capRemoved" ? ["capRemoved"] : judged,
    }
  })
}

/** The decision the writer acts on: a send that carries spend warnings is refused unless the caller confirmed them. */
export async function decideChange(
  ctx: ChangeContext & { confirmSpend: boolean },
  live: AdsEntityLive,
): Promise<{ decision: AdsEntityChangeDecision; raise: RaiseCheck | null }> {
  const { decision, warnings, raise } = await evaluateChange(ctx, live)
  return decision.kind === "send" && warnings.length > 0 && !ctx.confirmSpend
    ? {
        decision: {
          kind: "refuse",
          code: "confirmSpendRequired",
          before: decision.before,
          field: decision.field,
        },
        raise: null,
      }
    : { decision, raise }
}
