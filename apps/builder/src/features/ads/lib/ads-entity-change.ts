import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import type {
  PreviewChangeOutput,
  SpendGuardRails,
} from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import type { DuplicateEntityCode } from "@chatbotx.io/business/ads-entity-management/entity-structure-schema"

/** Where a change lands: the amount editors of the dialog. */
export type AmountKind = "budget" | "spendCap" | "bid"

/** The bid strategies whose amount is a cap or a target cost: the only bids this app changes (Ad Set reference). */
const BID_AMOUNT_STRATEGIES: readonly string[] = [
  "LOWEST_COST_WITH_BID_CAP",
  "COST_CAP",
]

/**
 * What the Campaigns tab offers on a row. Meta changes names, budgets, spend
 * caps, schedules and bids (the adapter's `actions`) and duplicates and deletes
 * at every level; TikTok only changes the budget of a campaign or an ad group
 * and copies a campaign (its ordinary ad group update is a full replacement and
 * is never sent); Google gets no control at all. A budget is edited where the object holds it (`daily` or
 * `lifetime`): a campaign whose budget sits on its ad sets, an ad set whose
 * budget sits on the campaign, and an ad have none to edit here.
 */
export function entityEditsOf(
  row: Pick<CampaignTreeRow, "network" | "level" | "presence" | "settings">,
  canManage: boolean,
  now: Date = new Date(),
): {
  rename: boolean
  duplicate: boolean
  delete: boolean
  budget: boolean
  spendCap: boolean
  startTime: boolean
  endTime: boolean
  bid: boolean
} {
  const isLive = canManage && row.presence !== "deleted"
  const isEditable = isLive && row.network === "meta"
  const isTiktok = isLive && row.network === "tiktok"
  const holdsBudget =
    row.settings?.budgetKind === "daily" ||
    row.settings?.budgetKind === "lifetime"
  const isAdSet = isEditable && row.level === "adSet" && row.settings !== null
  const startAt = row.settings?.startAt ?? null
  const endAt = row.settings?.endAt ?? null
  return {
    rename: isEditable,
    // A paused copy: any level of a Meta object that is still there, a TikTok campaign.
    duplicate: isEditable || (isTiktok && row.level === "campaign"),
    // The delete (for a superAdmin): Meta only, TikTok has none yet.
    delete: isEditable,
    budget: (isEditable || isTiktok) && row.level !== "ad" && holdsBudget,
    spendCap: isEditable && row.level === "campaign" && row.settings !== null,
    // The start moves only before it has begun; an end only while it is still ahead (or not set).
    startTime: isAdSet && startAt !== null && new Date(startAt) > now,
    endTime:
      isAdSet && startAt !== null && (endAt === null || new Date(endAt) > now),
    bid:
      isAdSet &&
      (row.settings?.bidAmount ?? null) !== null &&
      // An ad set under campaign budget optimization carries no strategy of its own: the preview reads the campaign's and decides.
      (row.settings?.bidStrategy == null ||
        BID_AMOUNT_STRATEGIES.includes(row.settings.bidStrategy)),
  }
}

/** Every refusal in customer words: the message key of each code (a miss is a type error). */
export const ENTITY_CHANGE_CODE_KEYS = {
  invalidId: "ads.entityChange.code.invalidId",
  notFound: "ads.entityChange.code.notFound",
  notConnected: "ads.entityChange.code.notConnected",
  notSupported: "ads.entityChange.code.notSupported",
  inventoryUnavailable: "ads.entityChange.code.inventoryUnavailable",
  tooSoon: "ads.entityChange.code.tooSoon",
  throttled: "ads.entityChange.code.throttled",
  permissionMissing: "ads.entityChange.code.permissionMissing",
  reconnectRequired: "ads.entityChange.code.reconnectRequired",
  providerRejected: "ads.entityChange.code.providerRejected",
  providerUnavailable: "ads.entityChange.code.providerUnavailable",
  writeUnconfirmed: "ads.entityChange.code.writeUnconfirmed",
  readBackFailed: "ads.entityChange.code.readBackFailed",
  previewRequired: "ads.entityChange.code.previewRequired",
  stale: "ads.entityChange.code.stale",
  confirmSpendRequired: "ads.entityChange.code.confirmSpendRequired",
  aboveMaximum: "ads.entityChange.code.aboveMaximum",
  maximumUnverifiable: "ads.entityChange.code.maximumUnverifiable",
  belowSpendFloor: "ads.entityChange.code.belowSpendFloor",
  invalidAmount: "ads.entityChange.code.invalidAmount",
  budgetOnCampaign: "ads.entityChange.code.budgetOnCampaign",
  budgetOnAdSets: "ads.entityChange.code.budgetOnAdSets",
  scheduleInPast: "ads.entityChange.code.scheduleInPast",
  scheduleOrder: "ads.entityChange.code.scheduleOrder",
  alreadyStarted: "ads.entityChange.code.alreadyStarted",
  bidNotApplicable: "ads.entityChange.code.bidNotApplicable",
  conflictingTargets: "ads.entityChange.code.conflictingTargets",
  invalidTarget: "ads.entityChange.code.invalidTarget",
  approvalRequired: "ads.entityChange.code.approvalRequired",
  deepCopyTooLarge: "ads.entityChange.code.deepCopyTooLarge",
  copyNotAvailable: "ads.entityChange.code.copyNotAvailable",
  deepCopyRequired: "ads.entityChange.code.deepCopyRequired",
} as const satisfies Record<DuplicateEntityCode, string>

export const WARNING_KEYS = {
  overRatio: "ads.entityChange.warning.overRatio",
  overRatioOfDayAgo: "ads.entityChange.warning.overRatioOfDayAgo",
  capRemoved: "ads.entityChange.warning.capRemoved",
} as const satisfies Record<PreviewChangeOutput["warnings"][number], string>

/** The same warnings worded for a bid (a raise above the bid now or 24 hours ago). */
export const BID_WARNING_KEYS = {
  ...WARNING_KEYS,
  overRatio: "ads.entityChange.warning.bidOverRatio",
  overRatioOfDayAgo: "ads.entityChange.warning.bidOverRatioOfDayAgo",
} as const satisfies Record<PreviewChangeOutput["warnings"][number], string>

/** The decimals a currency carries (VND and JPY 0, USD 2): the API refuses more, never rounds. */
export function currencyDecimals(currency: string | null): number {
  if (currency === null) {
    return 2
  }
  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    )
  } catch {
    return 2
  }
}

const LEADING_ZEROS = /^0+(?=\d)/
const TRAILING_ZEROS = /0+$/
const TRAILING_POINT = /\.$/
const AMOUNT_TEXT = /^\d{1,15}(\.\d{1,6})?$/

/** The typed amount as the plain decimal text the API takes, or null when it is not one (a comma, a sign or a letter is refused, never guessed). */
export function toAmountText(typed: string): string | null {
  const text = typed.trim()
  return AMOUNT_TEXT.test(text) ? text : null
}

/** A decimal text without its trailing zeros ("50.00" is "50"), for comparing amounts as numbers without floats. */
export function normalizeAmount(amount: string): string {
  const text = amount.trim()
  if (!text.includes(".")) {
    return text.replace(LEADING_ZEROS, "")
  }
  return text
    .replace(TRAILING_ZEROS, "")
    .replace(TRAILING_POINT, "")
    .replace(LEADING_ZEROS, "")
}

/** True when `typed` is the amount `expected` (the preview's target), whatever trailing zeros either has. */
export function isTypedConfirmation(
  typed: string,
  expected: string | null,
): boolean {
  const text = toAmountText(typed)
  return (
    expected !== null &&
    text !== null &&
    normalizeAmount(text) === normalizeAmount(expected)
  )
}

export type SpendGuardDraft = {
  warningRatio: string
  maximums: readonly { currency: string; amount: string }[]
}

export type SpendGuardDraftError =
  | "invalidRatio"
  | "invalidCurrency"
  | "invalidMaximum"
  | "duplicateCurrency"

const RATIO_TEXT = /^\d{1,3}(\.\d{1,2})?$/
const CURRENCY_CODE = /^[A-Z]{3}$/

/**
 * The save call's body for what the superAdmin typed, or the first problem:
 * an empty ratio goes back to the default; a currency that was saved and is no
 * longer listed is removed (`null`), the listed ones replace theirs.
 */
export function spendGuardInputOf(
  saved: Pick<SpendGuardRails, "maximums">,
  draft: SpendGuardDraft,
):
  | {
      ok: true
      value: {
        warningRatio: string | null
        maximums: Record<string, string | null>
      }
    }
  | { ok: false; error: SpendGuardDraftError } {
  const ratio = draft.warningRatio.trim()
  if (ratio !== "" && !(RATIO_TEXT.test(ratio) && Number(ratio) >= 1)) {
    return { ok: false, error: "invalidRatio" }
  }
  const maximums: Record<string, string | null> = {}
  for (const currency of Object.keys(saved.maximums)) {
    maximums[currency] = null
  }
  const listed = new Set<string>()
  for (const row of draft.maximums) {
    const currency = row.currency.trim().toUpperCase()
    const amount = toAmountText(row.amount)
    if (!CURRENCY_CODE.test(currency)) {
      return { ok: false, error: "invalidCurrency" }
    }
    if (amount === null || Number(amount) <= 0) {
      return { ok: false, error: "invalidMaximum" }
    }
    if (listed.has(currency)) {
      return { ok: false, error: "duplicateCurrency" }
    }
    listed.add(currency)
    maximums[currency] = amount
  }
  return {
    ok: true,
    value: { warningRatio: ratio === "" ? null : ratio, maximums },
  }
}

const LOCAL_TIME_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

/** The ISO-8601 time (UTC to the second) of what a `datetime-local` input holds in the browser's time zone, or null when it holds no date. */
export function toScheduleTime(local: string): string | null {
  if (!LOCAL_TIME_TEXT.test(local)) {
    return null
  }
  const time = new Date(local).getTime()
  return Number.isNaN(time)
    ? null
    : `${new Date(time).toISOString().slice(0, 19)}Z`
}

/** The inclusive end of a date filter as the API's exclusive `to`: the start of the next day in the browser's time zone. */
export function startOfNextDay(date: string): string | null {
  const parts = date.split("-").map(Number)
  const [year, month, day] = parts
  if (year === undefined || month === undefined || day === undefined) {
    return null
  }
  const next = new Date(year, month - 1, day + 1)
  return Number.isNaN(next.getTime()) ? null : next.toISOString()
}

/** The start of a date filter as the API's `from`: midnight of that day in the browser's time zone. */
export function startOfDay(date: string): string | null {
  const parts = date.split("-").map(Number)
  const [year, month, day] = parts
  if (year === undefined || month === undefined || day === undefined) {
    return null
  }
  const start = new Date(year, month - 1, day)
  return Number.isNaN(start.getTime()) ? null : start.toISOString()
}
