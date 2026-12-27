import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import type {
  AdsEntityChangeDecision,
  AdsEntityLive,
} from "../ads-analytics/network-adapter"
import {
  type EntityChange,
  type EntityChangeCode,
  type EntityChangeField,
  NO_SPEND_CAP,
} from "./entity-change-schema"
import {
  formatAmount,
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
}

type Verdict = {
  refused: EntityChangeCode | null
  warnings: SpendWarningKind[]
}

export type ChangeEvaluation = {
  decision: AdsEntityChangeDecision
  warnings: SpendWarningKind[]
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
  const left = parseAmount(a, decimals)
  const right = parseAmount(b, decimals)
  return left !== null && right !== null ? left === right : a === b
}

/** The budget the object held 24 hours ago per our own history (its oldest sent change's `expected`), else null. */
async function budgetDayAgo(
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
      return { decision: { kind: "noop", field, before }, warnings: [] }
    }
    const verdict = await judge()
    return verdict.refused
      ? refuse(verdict.refused, before, field)
      : {
          decision: { kind: "send", field, before, target },
          warnings: verdict.warnings,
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
        dayAgo: await budgetDayAgo(ctx, field),
        target,
        daysLeft: live.daysLeft,
        spent: live.spent,
        settings: ctx.settings,
      })
      return { refused: verdict.refused, warnings: verdict.warnings }
    })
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
): Promise<AdsEntityChangeDecision> {
  const { decision, warnings } = await evaluateChange(ctx, live)
  return decision.kind === "send" && warnings.length > 0 && !ctx.confirmSpend
    ? {
        kind: "refuse",
        code: "confirmSpendRequired",
        before: decision.before,
        field: decision.field,
      }
    : decision
}
