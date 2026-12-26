import {
  GOOGLE_ADS_LEVEL_ROW_LIMIT,
  type GoogleAdsInsightRow,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import {
  getGoogleDailyCap,
  WORKSPACE_SHARE_OF_CREDENTIAL_CAP,
} from "../../ads-analytics/google-read-quota"
import {
  googleActionContextOf,
  googleReadTokenOf,
} from "../../ads-analytics/google-reporting-access"
import {
  googleAcceleratorReservedShare,
  loadGoogleCall,
  sendAdmittedRequest,
  stripNonDigits,
} from "../adapters/google"
import {
  fairInventoryDailyBudget,
  sharedCapInventoryBudgets,
} from "../cost-model"
import { SYNC_CREDENTIAL_TYPE_BY_NETWORK } from "../credential-scope"
import { toDecimalString } from "../status-map"
import { RunSupersededError } from "../types"
import {
  type AdsInsightsAdapter,
  EMPTY_INSIGHT_METRICS,
  type InsightReadRow,
} from "./types"

const MICROS_SCALE = 6
/** Google sends conversions as doubles: kept to the micro-conversion, as an exact decimal string. */
const CONVERSION_SCALE = 6

const toMetrics = (row: GoogleAdsInsightRow): InsightReadRow["metrics"] => ({
  ...EMPTY_INSIGHT_METRICS,
  spend: toDecimalString(row.costMicros, MICROS_SCALE),
  impressions: row.impressions,
  clicksAll: row.clicks,
  conversions: row.conversions.toFixed(CONVERSION_SCALE),
  conversionsValue: row.conversionsValue.toFixed(CONVERSION_SCALE),
  allConversions: row.allConversions.toFixed(CONVERSION_SCALE),
})

/**
 * Google insights: ONE admitted SearchStream per window. Daily rows are per ad
 * (`adGroupId~adId`), hourly rows per ad group (Google has no `segments.hour`
 * on ads). linkClicks, messaging, leads, comments, reach and the
 * purchase-category conversions stay NULL here: the purchase category needs a
 * second query (a later part). Docs only, not checked on a real account.
 */
export const googleInsightsAdapter: AdsInsightsAdapter = {
  network: "google",
  credentialType: SYNC_CREDENTIAL_TYPE_BY_NETWORK.google,
  hourlyLevel: "adSet",
  maxDaysPerRead: { daily: 14, hourly: 3 },
  // Late conversions are credited back to the click day for up to 30 days.
  correctionWindowDays: 30,

  async insightsDailyBudget(workspaceId, activeWorkspaceCount) {
    const token = await googleReadTokenOf(workspaceId)
    if ("failure" in token) {
      return 0
    }
    const budgets = sharedCapInventoryBudgets({
      dailyCap: getGoogleDailyCap(token.token.accessLevel),
      workspaceShare: WORKSPACE_SHARE_OF_CREDENTIAL_CAP,
      jobClass: "insights",
      reservedShare: googleAcceleratorReservedShare(),
    })
    return budgets
      ? fairInventoryDailyBudget({ ...budgets, activeWorkspaceCount })
      : null
  },

  async readInsights({
    workspaceId,
    credentialId,
    accountKey,
    grain,
    window,
    jobClass,
    heartbeat,
  }) {
    const callResult = await loadGoogleCall(workspaceId)
    if ("failure" in callResult) {
      return { outcome: "failed", failure: callResult.failure }
    }
    const call = { ...callResult.call, credentialId }
    // The connection reads ONE customer: another account's job must not store its numbers.
    if (
      stripNonDigits(call.integration.customerId) !== stripNonDigits(accountKey)
    ) {
      return { outcome: "failed", failure: { category: "permission" } }
    }
    const read = await sendAdmittedRequest(
      call,
      jobClass,
      heartbeat,
      async () =>
        integrationGoogleAds.runAction("getInsightRows", {
          ctx: await googleActionContextOf(call),
          props: {
            developerToken: call.token.developerToken,
            customerId: call.integration.customerId,
            grain,
            from: window.from,
            to: window.to,
          },
        }),
    ).catch((err: unknown) => {
      if (err instanceof RunSupersededError) {
        return "superseded" as const
      }
      throw err
    })
    if (read === "superseded") {
      return { outcome: "superseded" }
    }
    if ("failure" in read) {
      return { outcome: "failed", failure: read.failure }
    }
    // The query asks for one row more than the bound: more is a cut read, never a complete one.
    if (read.value.length > GOOGLE_ADS_LEVEL_ROW_LIMIT) {
      return { outcome: "failed", failure: { category: "tooLarge" } }
    }
    return {
      outcome: "complete",
      rows: read.value.map((row) => ({
        entityKey: row.entityKey,
        localDate: row.date,
        localHour: row.hour,
        metrics: toMetrics(row),
      })),
    }
  },
}
