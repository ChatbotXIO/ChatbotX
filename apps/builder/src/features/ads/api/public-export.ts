import { exportAdsReport } from "@chatbotx.io/business/ads-export"
import {
  adsReportExportQuerySchema,
  adsReportExportSchema,
} from "@chatbotx.io/business/ads-export/export-schema"
import { possibleErrorsOnAdsConversationsReport } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

/** Reading a report: the reporting scope, so a read-only token can download it too. */
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const adsExportPublicRouter = {
  exportReport: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/reports/export",
      summary: "Export Ads report tab as CSV",
      description:
        "Returns the CSV file of an Ads report tab in the response (`csv`, `fileName`, `rowCount`, `dataAsOf`), what the Download button of the Time and Ads pages saves. Send the tab's own report input: `tab: time` with the input of `ads.getTimeReport` (`bucket` required), or `tab: attributed` with the input of `ads.getAttributedAds` (`level`, filters and sort), plus `columns`, the columns to write in order. The report is read once with the same rules as those operations and every matching row is written (paging fields are accepted and ignored), in the report's order (the Time tab newest first). After the header and the rows: the totals (`rowType` `total`; the network's totals in several currencies are one `currencyTotal` row each, never added), then after an empty line the report's notes as `key,value` (range in the workspace timezone, timezone, `dataAsOf`, when counting started, filters, sort, each network's state). An empty cell is a number the report does not know, never 0; revenue has one column per currency (`revenue.<ISO-3>`); `currency` is the row's ad account currency. Distinct phones and reach are never summed by the file: totals are the report's own. Every cell is quoted and one starting with =, +, -, @, a tab or a carriage return gets a leading single quote, so a spreadsheet never runs it as a formula; the file starts with a UTF-8 byte-order mark. The same limits as the reports: at most 366 days (hour buckets 31), 50 inboxes, 10,000 rows, and an 8 MiB file; over a limit the answer is `state: tooLarge` with a `reason` and no file, never a cut one.",
      tags: ["Ads"],
    })
    .input(
      adsReportExportQuerySchema.meta({
        examples: [
          {
            tab: "attributed",
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-08T00:00:00+07:00",
            level: "campaign",
            columns: ["closed", "rev", "phone", "spend", "impr"],
          },
          {
            tab: "time",
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-08T00:00:00+07:00",
            bucket: "day",
            columns: [
              "adConversations",
              "conversations.meta",
              "phones",
              "newOrders",
              "closedOrders",
              "revenue",
            ],
          },
        ],
      }),
    )
    .output(
      adsReportExportSchema.meta({
        examples: [
          {
            state: "ready",
            fileName: "ads-attributed-campaign-2026-12-01-2026-12-07.csv",
            mimeType: "text/csv;charset=utf-8",
            csv: '\uFEFF"rowType","network","adAccountId","campaignId","name","currency","closedOrders","revenue.VND","spend"\n"row","meta","act_1234567890","120200000000001","Tết sale","VND","6","5400000","1250000"\n"total","","","","","VND","6","5400000","1250000"\n\n"report","attributed"\n',
            rowCount: 1,
            dataAsOf: "2026-12-08T03:00:00.000Z",
          },
        ],
      }),
    )
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ context, input }) =>
      exportAdsReport({ ...input, workspaceId: context.workspace.id }),
    ),
}
