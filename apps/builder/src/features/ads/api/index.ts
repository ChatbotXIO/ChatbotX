import {
  adsConversionService,
  contactReferralEventService,
  getCapiDeliverySummary,
} from "@chatbotx.io/business"
import { z } from "zod"
import { possibleErrorsOnAdsRange } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  listAdsConversionRulesRequest,
  listAdsConversionRulesResponse,
} from "../schema/conversion-rule"
import {
  capiDeliverySummaryPublicResponse,
  getCtwaFunnelPublicRequest,
} from "../schema/public"
import {
  referralStatsRequest,
  referralStatsResponse,
} from "../schema/referral-stats"
import { adsAttentionAPI } from "./attention"
import { adsBreakdownAPI } from "./breakdown"
import { adsCampaignTreeAPI } from "./campaign-tree"
import { adsCreateRequestsAPI } from "./create-requests"
import { adsEntityManagementAPI } from "./entity-management"
import { adsExportAuthenticatedAPI } from "./export"
import { adsLeadFormsAPI } from "./lead-forms"
import { adsLeadSignalsAPI } from "./lead-signals"
import { adsLeadsAPI } from "./leads"
import { adsNetworkHistoryAPI } from "./network-history"
import { adsNotRunningAPI } from "./not-running"
import { adsReportingAuthenticatedAPI } from "./reporting"
import { adsSavedViewsAPI } from "./saved-views"
import { adsStagedChangesAPI } from "./staged-changes"
import { adsSyncAPI } from "./sync"
import { adsTrackingLinksAPI } from "./tracking-links"
import { adsViewPreferencesAPI } from "./view-preferences"

export const adsAPI = {
  ...adsReportingAuthenticatedAPI,
  ...adsExportAuthenticatedAPI,
  ...adsViewPreferencesAPI,
  ...adsEntityManagementAPI,
  ...adsStagedChangesAPI,
  ...adsBreakdownAPI,
  ...adsNetworkHistoryAPI,
  ...adsCreateRequestsAPI,
  ...adsTrackingLinksAPI,
  ...adsSyncAPI,
  ...adsLeadsAPI,
  ...adsLeadFormsAPI,
  ...adsLeadSignalsAPI,
  ...adsCampaignTreeAPI,
  ...adsSavedViewsAPI,
  ...adsNotRunningAPI,
  ...adsAttentionAPI,

  listRules: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/conversion-rules",
      summary: "List Ads conversion rules",
      tags: ["Ads"],
    })
    .input(listAdsConversionRulesRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspacePermissionMiddleware("ads"), (input) => input.workspaceId)
    .output(listAdsConversionRulesResponse)
    .handler(async ({ input }) => ({
      data: await adsConversionService.list(input),
    })),

  // Overview's "Contacts by ad" card: readable by every member with `ads` or `analytics`.
  getReferralStats: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/referral-stats",
      summary: "Get contacts and conversions per ad for the Ads dashboard",
      tags: ["Ads"],
    })
    .input(referralStatsRequest.extend({ workspaceId: z.string() }))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(referralStatsResponse)
    .handler(async ({ input }) => ({
      data: await contactReferralEventService.getAdStats(input),
    })),

  // Private twin of `ads.getCapiDelivery` (`/v1/ads/capi-delivery`): same input
  // contract and the same service function (a range before the stored history
  // is a `rangeTooOld` 4xx here too). The Overview card sends `allChannels`.
  getCapiDeliverySummary: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/capi-delivery",
      summary: "Get Conversions API delivery",
      tags: ["Ads"],
    })
    .input(
      getCtwaFunnelPublicRequest.and(z.object({ workspaceId: z.string() })),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(capiDeliverySummaryPublicResponse)
    .errors(possibleErrorsOnAdsRange)
    .handler(({ input }) => getCapiDeliverySummary(input)),
}
