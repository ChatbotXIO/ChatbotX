import {
  integrationLeadConnectorService,
  isActiveConnectionStatus,
} from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { isLeadConnectorConfigured } from "../lib/load-lead-connector"
import {
  type LeadConnectorStatus,
  leadConnectorStatusResource,
} from "../schema"

const loadStatus = async (
  workspaceId: string,
): Promise<LeadConnectorStatus> => {
  const [name, isConfigured, row] = await Promise.all([
    resolveLeadConnectorName(workspaceId),
    isLeadConnectorConfigured(workspaceId),
    // The same row and status rule as the token the step runs with.
    integrationLeadConnectorService.findByWorkspace({ workspaceId }),
  ])

  let connection: LeadConnectorStatus["connection"] = "none"
  if (row) {
    connection =
      row.connectionStatus && isActiveConnectionStatus(row.connectionStatus)
        ? "connected"
        : "needsReauth"
  }

  return { name, available: isConfigured || row !== null, connection }
}

/**
 * Builder-only: the flow editor names the leadConnector step, offers it in its
 * menus and says whether it can run. Any member of the workspace may read it.
 */
export const leadConnectorAPI = {
  getStatus: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/lead-connector/status",
      summary: "Get LeadConnector status (builder)",
      tags: ["Integrations"],
    })
    .input(z.object({ workspaceId: zodBigintAsString() }))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(leadConnectorStatusResource)
    .handler(async ({ input }) => await loadStatus(input.workspaceId)),
}
