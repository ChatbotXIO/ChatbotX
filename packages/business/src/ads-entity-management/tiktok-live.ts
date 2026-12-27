import { metaCurrencyDecimals } from "@chatbotx.io/integration-facebook-ads"
import {
  getAdvertiserInfo,
  readTiktokBudgetObject,
  TIKTOK_BUDGET_MODE,
  type TiktokBudgetObject,
} from "@chatbotx.io/integration-tiktok-ads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import type { AdsEntityLive } from "../ads-analytics/network-adapter"
import {
  chargedTiktokRead,
  type TiktokReportingAccess,
} from "../ads-analytics/tiktok-reporting-access"
import { toDecimalString } from "../ads-sync/status-map"
import type { EntityChangeCode } from "./entity-change-schema"
import { codeOfReportFailure, type RefusedCode } from "./refusal"

// One TikTok campaign or ad group read live (its budget, currency and time
// zone): shared by the budget writer, the preview and the status writer.

/** The decimals of a TikTok budget are the currency's (VND and JPY none, USD two), the same units the spend ledger counts every network in. */

const PERIOD_BY_MODE: Readonly<Record<string, "daily" | "lifetime">> = {
  [TIKTOK_BUDGET_MODE.daily]: "daily",
  [TIKTOK_BUDGET_MODE.lifetime]: "lifetime",
}

/** A TikTok object the workspace's connection owns, with how to reach it. */
export type TiktokTarget = {
  access: TiktokReportingAccess
  advertiserId: string
}

export type LiveRead =
  | {
      state: "ok"
      live: AdsEntityLive
      /** The advertiser's IANA time zone, null when TikTok sent none. */
      timezone: string | null
    }
  | { state: "refused"; code: EntityChangeCode; retryAfterSeconds?: number }

export const refusedRead = (refusal: RefusedCode): LiveRead => ({
  state: "refused",
  code: refusal.code,
  ...(refusal.retryAfterSeconds === undefined
    ? {}
    : { retryAfterSeconds: refusal.retryAfterSeconds }),
})

const amountOf = (budget: number, decimals: number): string =>
  toDecimalString(Math.round(budget * 10 ** decimals), decimals)

function liveOf(input: {
  raw: TiktokBudgetObject
  level: AdsLevel
  advertiserId: string
  currency: string
  observedAt: Date
}): AdsEntityLive | null {
  const { raw, level, advertiserId, currency, observedAt } = input
  const decimals = metaCurrencyDecimals(currency)
  const mode = raw.budgetMode
  const period = mode ? PERIOD_BY_MODE[mode] : undefined
  const isUnlimited = mode === null || mode === TIKTOK_BUDGET_MODE.unlimited
  if (!(isUnlimited || period)) {
    // A dynamic daily budget (a weekly average) or a mode we do not know: no amount to change.
    return null
  }
  const budget =
    period && raw.budget !== null
      ? { period, amount: amountOf(raw.budget, decimals), remaining: null }
      : null
  return {
    adAccountId: advertiserId,
    currency,
    decimals,
    name: raw.name,
    configuredStatus: raw.operationStatus,
    budget,
    inheritedBudget: null,
    spendCap: null,
    schedule: { startAt: null, endAt: null },
    bid: { amount: null, strategy: null },
    minimumBudget: null,
    daysLeft: null,
    spent: null,
    observedAt,
    inventory: {
      name: raw.name,
      ...(level === "ad"
        ? {}
        : {
            dailyBudget: budget?.period === "daily" ? budget.amount : null,
            lifetimeBudget:
              budget?.period === "lifetime" ? budget.amount : null,
          }),
    },
  }
}

/** One object and its advertiser's currency and time zone, two counted reads. */
export async function readTiktokLive(
  target: TiktokTarget,
  level: AdsLevel,
  id: string,
): Promise<LiveRead> {
  const { access, advertiserId } = target
  const observedAt = new Date()
  const object = await chargedTiktokRead({
    access,
    advertiserId,
    endpoint: level === "campaign" ? "campaign/get" : "adgroup/get",
    read: (token) =>
      readTiktokBudgetObject(token, {
        advertiserId,
        level: level === "campaign" ? "campaign" : "adGroup",
        id,
      }),
  })
  if ("failure" in object) {
    return refusedRead(codeOfReportFailure(object.failure))
  }
  if (!object.value) {
    return { state: "refused", code: "notFound" }
  }
  const info = await chargedTiktokRead({
    access,
    advertiserId,
    endpoint: "advertiser/info",
    read: (token) => getAdvertiserInfo(token, [advertiserId]),
  })
  if ("failure" in info) {
    return refusedRead(codeOfReportFailure(info.failure))
  }
  const advertiser = info.value.find(
    (entry) => entry.advertiserId === advertiserId,
  )
  if (!advertiser?.currency) {
    return { state: "refused", code: "inventoryUnavailable" }
  }
  const live = liveOf({
    raw: object.value,
    level,
    advertiserId,
    currency: advertiser.currency,
    observedAt,
  })
  return live
    ? { state: "ok", live, timezone: advertiser.timezone }
    : { state: "refused", code: "notSupported" }
}
