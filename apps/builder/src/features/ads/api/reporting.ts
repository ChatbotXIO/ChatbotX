import {
  adsAnalyticsService,
  adsSettingsService,
  getAdsAttributedAds,
  getAdsTimeReport,
  listAdsCreatives,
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
import {
  adsCreativesInputSchema,
  adsCreativesSchema,
} from "@chatbotx.io/business/ads-creatives/schema"
import {
  adsSettingsSchema,
  updateAdsSettingsSchema,
} from "@chatbotx.io/business/ads-settings/schema"
import { z } from "zod"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import {
  possibleErrorsOnAdsConversationsReport,
  possibleErrorsOnAdsReport,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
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

  listCreatives: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/creatives",
      summary: "List creatives with their results",
      tags: ["Ads"],
    })
    .input(adsCreativesInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(adsCreativesSchema)
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ input }) => listAdsCreatives(input)),

  listReportingAdAccounts: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/ad-accounts",
      summary: "List reporting ad accounts",
      tags: ["Ads"],
    })
    .input(
      withWorkspaceIdSchema.extend({
        includeUnselected: z.boolean().optional(),
      }),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(reportingAdAccountsSchema)
    .handler(({ input }) => adsAnalyticsService.listReportingAdAccounts(input)),

  getSettings: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/settings",
      summary: "Get Ads settings",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(adsSettingsSchema)
    .handler(({ context }) => adsSettingsService.get(context.workspace.id)),

  updateSettings: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ads/settings",
      summary: "Update Ads settings",
      tags: ["Ads"],
    })
    .input(updateAdsSettingsSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(adsSettingsSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      adsSettingsService.update(context.workspace.id, {
        phoneCountMode: input.phoneCountMode,
        adAccounts: input.adAccounts,
      }),
    ),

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
