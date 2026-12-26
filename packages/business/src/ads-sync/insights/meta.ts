import {
  type FacebookSyncInsightRow,
  getSyncAdInsights,
} from "@chatbotx.io/integration-facebook-ads"
import { createReportRequestScope } from "../../ads-analytics/reporting-sources"
import { listSourceCandidates, readEdge, toReadFailure } from "../adapters/meta"
import {
  fairInventoryDailyBudget,
  PER_WINDOW_BUDGETS,
  perWindowInventoryBudgets,
} from "../cost-model"
import { SYNC_CREDENTIAL_TYPE_BY_NETWORK } from "../credential-scope"
import { toRefusedReadFailure } from "../types"
import {
  type AdsInsightsAdapter,
  EMPTY_INSIGHT_METRICS,
  type InsightReadRow,
} from "./types"

/** Meta attributes conversions for up to 28 days and corrects a day's numbers until then. */
const META_CORRECTION_WINDOW_DAYS = 28

/** Meta sends reach and frequency as 0 for an hour: an hour has none, so they stay NULL (docs only, not checked on a real account). */
function toInsightRow(
  row: FacebookSyncInsightRow,
  grain: "daily" | "hourly",
): InsightReadRow {
  const isHourly = grain === "hourly"
  return {
    entityKey: row.adId,
    localDate: row.localDate,
    localHour: isHourly ? row.localHour : null,
    metrics: {
      ...EMPTY_INSIGHT_METRICS,
      spend: row.spend,
      impressions: row.impressions,
      clicksAll: row.clicksAll,
      linkClicks: row.linkClicks,
      messagingConversationsStarted: row.conversationsStarted,
      newMessagingConversations: row.newMessagingConversations,
      leads: row.leads,
      purchases: row.purchases,
      purchaseValue: row.purchaseValue,
      comments: row.comments,
      reach: isHourly ? null : row.reach,
      frequency: isHourly ? null : row.frequency,
    },
  }
}

export const metaInsightsAdapter: AdsInsightsAdapter = {
  network: "meta",
  credentialType: SYNC_CREDENTIAL_TYPE_BY_NETWORK.meta,
  hourlyLevel: "ad",
  maxDaysPerRead: { daily: 7, hourly: 1 },
  correctionWindowDays: META_CORRECTION_WINDOW_DAYS,
  insightsDailyBudget: (_workspaceId, activeWorkspaceCount) =>
    Promise.resolve(
      fairInventoryDailyBudget({
        ...perWindowInventoryBudgets(PER_WINDOW_BUDGETS.meta, "insights"),
        activeWorkspaceCount,
      }),
    ),

  async readInsights({
    workspaceId,
    credentialId,
    accountKey,
    access,
    grain,
    window,
    jobClass,
    heartbeat,
  }) {
    const read = await readEdge({
      businessUseCase: "ads_insights",
      heartbeat,
      workspaceId,
      credentialId,
      jobClass,
      adAccountId: accountKey,
      candidates: await listSourceCandidates(workspaceId, access),
      scope: createReportRequestScope(),
      list: (args) =>
        getSyncAdInsights({
          ...args,
          since: window.from,
          until: window.to,
          grain,
        }),
    })
    if (read.status !== "ok") {
      return { outcome: "failed", failure: toReadFailure(read) }
    }
    if ("refused" in read.value) {
      return read.value.refused === "superseded"
        ? { outcome: "superseded" }
        : {
            outcome: "failed",
            failure: toRefusedReadFailure({
              reason: read.value.refused,
              retryAfterSeconds: read.value.retryAfterSeconds,
            }),
          }
    }
    // A cut read is never a smaller window's worth of rows: the caller halves the window.
    if (read.value.read.truncated) {
      return { outcome: "failed", failure: { category: "tooLarge" } }
    }
    return {
      outcome: "complete",
      rows: read.value.read.data.map((row) => toInsightRow(row, grain)),
    }
  },
}
