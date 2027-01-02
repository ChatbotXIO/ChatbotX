import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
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

const base = authorizedAPI.errors(intelligenceErrors)
const workspace = z.object({ workspaceId: zodBigintAsString() })
export const intelligenceReportsPrivate = {
  getReports: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports",
      summary: "getReports",
      description:
        "Source-validated conversation intelligence metrics. Uses workspace timezone, scoped Channel/Inbox filters and previous equal-length period. No model calls.",
      tags: ["Conversation Intelligence"],
    })
    .input(reportRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reportResource)
    .handler(({ context, input }) =>
      getIntelligenceReports(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  listFindings: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports/findings",
      summary: "List conversation intelligence findings",
      description:
        "Read B4 AI findings in the workspace timezone. Use the same filters as getReports and pass nextCursor as cursor until null. Sources and Inbox access are checked on each page. Requires analytics scope.",
      tags: ["Conversation Intelligence"],
    })
    .input(findingsRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(findingsResource)
    .handler(({ context, input }) =>
      listIntelligenceFindings(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  exportReports: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports/export",
      summary: "exportReports",
      description:
        "Source-validated conversation intelligence metrics. Uses workspace timezone, scoped Channel/Inbox filters and previous equal-length period. No model calls.",
      tags: ["Conversation Intelligence"],
    })
    .input(reportExportRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reportExportResource)
    .handler(({ context, input }) =>
      exportIntelligenceReports(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  getReportLayout: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports/layout",
    })
    .input(workspace)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reportLayoutResource)
    .handler(({ context }) =>
      getReportLayout({ ...context, member: context.workspaceMember }),
    ),
  updateReportLayout: base
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports/layout/update",
    })
    .input(reportLayoutUpdateRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reportLayoutResource)
    .handler(({ context, input, errors }) =>
      updateReportLayout(
        { ...context, member: context.workspaceMember },
        input,
        (data) => errors.conversationIntelligenceConflict(data),
      ),
    ),
  resetReportLayout: base
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports/layout/reset",
    })
    .input(reportLayoutResetRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reportLayoutResource)
    .handler(({ context, input, errors }) =>
      resetReportLayout(
        { ...context, member: context.workspaceMember },
        input,
        (data) => errors.conversationIntelligenceConflict(data),
      ),
    ),
}
