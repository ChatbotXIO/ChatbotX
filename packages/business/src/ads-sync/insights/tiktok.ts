import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import {
  readInsightPage,
  type TiktokInsightMetrics,
  type TiktokInsightPage,
  type TiktokInsightRow,
} from "@chatbotx.io/integration-tiktok-ads"
import { MAX_PAGES } from "../../ads-analytics/tiktok-reporting-access"
import { loadTiktokAccess, sendAdmittedRequest } from "../adapters/tiktok"
import { createAdmissionWaiter } from "../admission-wait"
import {
  fairInventoryDailyBudget,
  PER_WINDOW_BUDGETS,
  perWindowInventoryBudgets,
} from "../cost-model"
import { SYNC_CREDENTIAL_TYPE_BY_NETWORK } from "../credential-scope"
import { RunSupersededError } from "../types"
import { diffLocalDates } from "./time"
import {
  type AdsInsightsAdapter,
  EMPTY_INSIGHT_METRICS,
  type InsightRead,
  type InsightReadRow,
  type ReadInsightsInput,
} from "./types"

/**
 * Hourly: ONE day per request (plan); daily: at most 7 days a read (the run
 * splits a longer window), well inside the 30 days TikTok allows with a day
 * dimension (`TIKTOK_REPORT_MAX_DAYS_BY_DAY`).
 */
const MAX_DAYS_PER_READ = { daily: 7, hourly: 1 } as const

/** Daily rows are re-read for the attribution lookback of the nightly correction (docs only, not checked on a real account). */
const CORRECTION_WINDOW_DAYS = 28

/** Read days of a window, both ends included. */
const daysOf = (window: ReadInsightsInput["window"]): number =>
  diffLocalDates(window.from, window.to) + 1

type MetricName = keyof TiktokInsightMetrics

const METRIC_NAMES = [
  "spend",
  "impressions",
  "reach",
  "clicks",
  "purchases",
  "purchaseValue",
  "comments",
  "directMessageConversations",
  "messagingAppConversations",
] as const satisfies readonly MetricName[]

const splitDecimal = (text: string): { scaled: bigint; scale: number } => {
  const [integerPart = "0", fractionPart = ""] = text
    .replace("-", "")
    .split(".")
  const scaled = BigInt(`${integerPart}${fractionPart}`)
  return {
    scaled: text.startsWith("-") ? -scaled : scaled,
    scale: fractionPart.length,
  }
}

/** Exact sum of two decimal texts; a missing side is the other side (NULL is not 0). */
function addDecimalText(left: string | null, right: string | null) {
  if (left === null || right === null) {
    return left ?? right
  }
  const leftParts = splitDecimal(left)
  const rightParts = splitDecimal(right)
  const scale = Math.max(leftParts.scale, rightParts.scale)
  const total =
    leftParts.scaled * 10n ** BigInt(scale - leftParts.scale) +
    rightParts.scaled * 10n ** BigInt(scale - rightParts.scale)
  const digits = (total < 0n ? -total : total)
    .toString()
    .padStart(scale + 1, "0")
  const integerPart = digits.slice(0, digits.length - scale)
  const fractionPart = digits.slice(digits.length - scale)
  return `${total < 0n ? "-" : ""}${integerPart}${scale > 0 ? `.${fractionPart}` : ""}`
}

const countOf = (text: string | null): number | null =>
  text === null ? null : Math.round(Number(text))

/**
 * The creative ids of an Upgraded Smart+ ad folded into the ad's canonical
 * key (what the inventory stores as `adKey`); an id that is neither a key nor
 * an alias stays as it is. Reach is a unique-people count and is not additive:
 * a key that several rows were folded into has no reach.
 */
function foldIntoCanonicalAds(
  rows: readonly TiktokInsightRow[],
  canonicalKeyByAlias: ReadonlyMap<string, string>,
): InsightReadRow[] {
  const groups = new Map<
    string,
    {
      entityKey: string
      localDate: string
      localHour: number | null
      parts: number
      metrics: TiktokInsightMetrics
    }
  >()
  for (const row of rows) {
    const entityKey = canonicalKeyByAlias.get(row.adId) ?? row.adId
    const groupKey = `${entityKey}|${row.localDate}|${row.localHour ?? ""}`
    const group = groups.get(groupKey)
    if (!group) {
      groups.set(groupKey, { ...row, entityKey, parts: 1 })
      continue
    }
    group.parts += 1
    for (const name of METRIC_NAMES) {
      group.metrics[name] = addDecimalText(
        group.metrics[name],
        row.metrics[name],
      )
    }
  }
  return [...groups.values()].map((group) => ({
    entityKey: group.entityKey,
    localDate: group.localDate,
    localHour: group.localHour,
    metrics: {
      ...EMPTY_INSIGHT_METRICS,
      spend: group.metrics.spend,
      impressions: countOf(group.metrics.impressions),
      clicksAll: countOf(group.metrics.clicks),
      purchases: group.metrics.purchases,
      purchaseValue: group.metrics.purchaseValue,
      comments: group.metrics.comments,
      tiktokDirectMessageConversations:
        group.metrics.directMessageConversations,
      tiktokMessagingAppConversations: group.metrics.messagingAppConversations,
      // Per-day reach of one ad only; hourly reads never ask for it.
      reach: group.parts === 1 ? countOf(group.metrics.reach) : null,
    },
  }))
}

/** Creative id -> canonical ad key, from the aliases the inventory stored for the account. */
async function loadCanonicalKeyByAlias(
  workspaceId: string,
  accountKey: string,
): Promise<Map<string, string>> {
  const accounts = await advertisingInventoryRepository.listAccounts({
    workspaceId,
    includeDeleted: true,
  })
  const account = accounts.find(
    (candidate) =>
      candidate.network === "tiktok" && candidate.accountKey === accountKey,
  )
  if (!account) {
    return new Map()
  }
  const aliases = await advertisingInventoryRepository.listAdAliases({
    workspaceId,
    advertisingAccountId: account.id,
  })
  return new Map(
    aliases.flatMap(({ adKey, aliasKeys }) =>
      aliasKeys.map((aliasKey): [string, string] => [aliasKey, adKey]),
    ),
  )
}

async function readInsights(input: ReadInsightsInput): Promise<InsightRead> {
  const { window, grain } = input
  if (input.level !== "ad" || daysOf(window) > MAX_DAYS_PER_READ[grain]) {
    return { outcome: "failed", failure: { category: "invalidRequest" } }
  }
  try {
    const tiktokAccess = await loadTiktokAccess(
      input.workspaceId,
      input.credentialId,
    )
    if ("failure" in tiktokAccess) {
      return { outcome: "failed", failure: tiktokAccess.failure }
    }
    const requestInput = {
      heartbeat: input.heartbeat,
      admit: createAdmissionWaiter({ heartbeat: input.heartbeat }),
      access: tiktokAccess.access,
      workspaceId: input.workspaceId,
      jobClass: input.jobClass,
      advertiserId: input.accountKey,
      endpoint: "report/integrated/get",
    }
    const rows: TiktokInsightRow[] = []
    for (let page = 1; ; page += 1) {
      if (page > MAX_PAGES) {
        return { outcome: "failed", failure: { category: "tooLarge" } }
      }
      const pageRead = await sendAdmittedRequest<TiktokInsightPage>({
        ...requestInput,
        read: (token) =>
          readInsightPage(token, {
            advertiserId: input.accountKey,
            grain,
            startDate: window.from,
            endDate: window.to,
            page,
          }),
      })
      if ("failure" in pageRead) {
        return { outcome: "failed", failure: pageRead.failure }
      }
      // The 20,000-ad cut: the rows are the newest ads only, never a complete window.
      if (pageRead.value.truncated) {
        return { outcome: "failed", failure: { category: "tooLarge" } }
      }
      rows.push(...pageRead.value.rows)
      if (page >= pageRead.value.totalPage) {
        break
      }
    }
    return {
      outcome: "complete",
      rows: foldIntoCanonicalAds(
        rows,
        await loadCanonicalKeyByAlias(input.workspaceId, input.accountKey),
      ),
    }
  } catch (err) {
    if (err instanceof RunSupersededError) {
      return { outcome: "superseded" }
    }
    throw err
  }
}

export const tiktokInsightsAdapter: AdsInsightsAdapter = {
  network: "tiktok",
  credentialType: SYNC_CREDENTIAL_TYPE_BY_NETWORK.tiktok,
  hourlyLevel: "ad",
  maxDaysPerRead: MAX_DAYS_PER_READ,
  correctionWindowDays: CORRECTION_WINDOW_DAYS,
  insightsDailyBudget: (_workspaceId, activeWorkspaceCount) =>
    Promise.resolve(
      fairInventoryDailyBudget({
        ...perWindowInventoryBudgets(PER_WINDOW_BUDGETS.tiktok, "insights"),
        activeWorkspaceCount,
      }),
    ),
  readInsights,
}
