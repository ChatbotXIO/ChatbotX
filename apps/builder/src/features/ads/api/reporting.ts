import {
  adsAnalyticsService,
  getAdsAttributedAds,
  getAdsTimeReport,
} from "@chatbotx.io/business"
import {
  adPerformanceReportInputSchema,
  adPerformanceReportSchema,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import {
  campaignPerformanceReportInputSchema,
  campaignPerformanceReportSchema,
} from "@chatbotx.io/business/ads-analytics/campaign-performance-report-schema"
import {
  adConversationsReportInputSchema,
  adConversationsReportSchema,
  connectionStatusesSchema,
  dailyPerformanceReportInputSchema,
  dailyPerformanceReportSchema,
  reportingAdAccountsSchema,
} from "@chatbotx.io/business/ads-analytics/reporting-schema"
import {
  adsAttributedAdsInputSchema,
  adsAttributedAdsSchema,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import {
  adsTimeReportInputSchema,
  adsTimeReportSchema,
} from "@chatbotx.io/business/ads-attribution/time-report-schema"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import {
  possibleErrorsOnAdsConversationsReport,
  possibleErrorsOnAdsReport,
  possibleErrorsOnListingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

/**
 * Builder twins of `public-reporting.ts`: the same `adsAnalyticsService` calls, with the caller's workspace as plain data. They
 * need the member permission `ads` or `analytics`. The Ads-wide disconnect has no twin here:
 * the UI disconnects through `disconnectFacebookAdsAction`.
 */
type WorkspaceInput = { workspaceId: string }
const workspaceIdOf = (input: WorkspaceInput) => input.workspaceId

export const adsReportingAuthenticatedAPI = {
  getAdPerformanceReport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/reports/ad-performance",
      summary: "Get ad performance report",
      tags: ["Ads"],
    })
    .input(adPerformanceReportInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(adPerformanceReportSchema)
    .errors(possibleErrorsOnAdsReport)
    .handler(({ input }) => adsAnalyticsService.getAdPerformanceReport(input)),

  getCampaignPerformanceReport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/reports/campaign-performance",
      summary: "Get campaign performance report",
      tags: ["Ads"],
    })
    .input(campaignPerformanceReportInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(campaignPerformanceReportSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) =>
      adsAnalyticsService.getCampaignPerformanceReport(input),
    ),

  getDailyPerformanceReport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/reports/daily-performance",
      summary: "Get daily ad performance",
      tags: ["Ads"],
    })
    .input(dailyPerformanceReportInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(dailyPerformanceReportSchema)
    .errors(possibleErrorsOnAdsReport)
    .handler(({ input }) =>
      adsAnalyticsService.getDailyPerformanceReport(input),
    ),

  getAdConversationsReport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/reports/conversations",
      summary: "Get ad conversations report",
      tags: ["Ads"],
    })
    .input(adConversationsReportInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(adConversationsReportSchema)
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ input }) =>
      adsAnalyticsService.getAdConversationsReport(input),
    ),

  getTimeReport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/reports/time",
      summary: "Get ads time report",
      tags: ["Ads"],
    })
    .input(adsTimeReportInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(adsTimeReportSchema)
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ input }) => getAdsTimeReport(input)),

  getAttributedAds: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/reports/attributed-ads",
      summary: "Get our numbers per ad, ad set or campaign",
      tags: ["Ads"],
    })
    .input(adsAttributedAdsInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(adsAttributedAdsSchema)
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ input }) => getAdsAttributedAds(input)),

  listReportingAdAccounts: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/ad-accounts",
      summary: "List reporting ad accounts",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(reportingAdAccountsSchema)
    .handler(({ input }) => adsAnalyticsService.listReportingAdAccounts(input)),

  listConnectionStatuses: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/connection-statuses",
      summary: "List ads connection statuses",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(connectionStatusesSchema)
    .handler(({ input }) => adsAnalyticsService.listConnectionStatuses(input)),
}
