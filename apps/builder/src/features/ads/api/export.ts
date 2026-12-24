import { exportAdsReport } from "@chatbotx.io/business/ads-export"
import {
  adsReportExportInputSchema,
  adsReportExportSchema,
} from "@chatbotx.io/business/ads-export/export-schema"
import { possibleErrorsOnAdsConversationsReport } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

/** Builder twin of `ads.exportReport`: every member who can read the report (`ads` or `analytics`) can download it. */
export const adsExportAuthenticatedAPI = {
  exportReport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/reports/export",
      summary: "Export Ads report tab as CSV",
      tags: ["Ads"],
    })
    .input(adsReportExportInputSchema)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceAdsReadMiddleware, (input) => input.workspaceId)
    .output(adsReportExportSchema)
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ context, input }) =>
      exportAdsReport(input, { userId: context.user.id }),
    ),
}
