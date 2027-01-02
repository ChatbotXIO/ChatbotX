import { possibleErrorsOnMutatingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  exportIntelligenceReports,
  getIntelligenceReports,
  getReportLayout,
  listIntelligenceFindings,
  resetReportLayout,
  updateReportLayout,
} from "../lib/report-operations"
import { intelligenceErrors } from "../schema/errors"
import {
  findingsRequest,
  findingsResource,
  reportExportRequest,
  reportExportResource,
  reportLayoutResetRequest,
  reportLayoutResource,
  reportLayoutUpdateRequest,
  reportRequest,
  reportResource,
} from "../schema/reports"

const base =
  workspaceTokenAuthAPIForScope("analytics").errors(intelligenceErrors)
const write = workspaceTokenAuthAPIForScope("analytics").errors({
  ...possibleErrorsOnMutatingResource,
  ...intelligenceErrors,
})
const tags = ["Conversation Intelligence"]
const metrics =
  "Source-validated conversation intelligence metrics. Uses workspace timezone, scoped Channel/Inbox filters and previous equal-length period. Each card has change versus that period: percent, points (pp) for rates, new when up from zero, or unavailable. Includes B4 finding codes, titles, contact and conversation IDs. No model calls."
export const intelligenceReportsPublic = {
  getReports: base
    .route({
      method: "GET",
      path: "/v1/conversation-intelligence/reports",
      summary: "Get conversation intelligence reports",
      description: metrics,
      tags,
    })
    .input(reportRequest)
    .output(reportResource)
    .handler(({ context, input }) => getIntelligenceReports(context, input)),
  listFindings: base
    .route({
      method: "GET",
      path: "/v1/conversation-intelligence/reports/findings",
      summary: "List conversation intelligence findings",
      description:
        "Read B4 AI findings in the workspace timezone. Use the same filters as getReports and pass nextCursor as cursor until null. Sources and Inbox access are checked on each page. Restart from the first page on conflict if a sorted cursor is no longer visible. Requires analytics scope.",
      tags,
    })
    .input(findingsRequest)
    .output(findingsResource)
    .handler(({ context, input }) => listIntelligenceFindings(context, input)),
  exportReports: base
    .route({
      method: "GET",
      path: "/v1/conversation-intelligence/reports/export",
      summary: "Export conversation intelligence reports",
      description: `${metrics} Returns CSV of every card, or only cardIds. Requires the exportConversationReports permission for members.`,
      tags,
    })
    .input(reportExportRequest)
    .output(reportExportResource)
    .handler(({ context, input }) => exportIntelligenceReports(context, input)),
  getReportLayout: base
    .route({
      method: "GET",
      path: "/v1/conversation-intelligence/reports/layout",
      summary: "Get conversation intelligence report layout",
      description:
        "The workspace's shared report layout: card order, hidden cards and chart colours. Without a saved layout returns the default (version 0; Due today and Due in the next 7 days hidden).",
      tags,
    })
    .output(reportLayoutResource)
    .handler(({ context }) => getReportLayout(context)),
  updateReportLayout: write
    .route({
      method: "POST",
      path: "/v1/conversation-intelligence/reports/layout/update",
      summary: "Save conversation intelligence report layout",
      description:
        "Saves card order, hidden cards and chart colours for everyone in the workspace. Pass version from getReportLayout as expectedVersion; when someone saved in between, nothing is saved and a conflict (reason layoutConflict) carries the current layout. Requires the customizeConversationReports permission for members.",
      tags,
    })
    .input(reportLayoutUpdateRequest)
    .output(reportLayoutResource)
    .handler(({ context, input, errors }) =>
      updateReportLayout(context, input, (data) =>
        errors.conversationIntelligenceConflict(data),
      ),
    ),
  resetReportLayout: write
    .route({
      method: "POST",
      path: "/v1/conversation-intelligence/reports/layout/reset",
      summary: "Restore default report layout or colours",
      description:
        "scope layout restores the default card order and hidden cards; scope colors restores the default chart colours. Applies to everyone in the workspace. Same expectedVersion conflict and permission as updateReportLayout.",
      tags,
    })
    .input(reportLayoutResetRequest)
    .output(reportLayoutResource)
    .handler(({ context, input, errors }) =>
      resetReportLayout(context, input, (data) =>
        errors.conversationIntelligenceConflict(data),
      ),
    ),
}
