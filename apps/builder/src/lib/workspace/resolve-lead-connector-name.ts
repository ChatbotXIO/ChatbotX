import { tenantService, workspaceService } from "@chatbotx.io/business"
import { cache } from "react"

/**
 * The name of the LeadConnector integration in a workspace, from the
 * workspace's own tenant (never the viewer's or the owner's). Every label that
 * names the integration reads it here; resolved once per request.
 */
export const resolveLeadConnectorName = cache(
  async (workspaceId: string): Promise<string> => {
    const { tenantId } = await workspaceService.findById({ id: workspaceId })
    return await tenantService.resolveLeadConnectorName({ tenantId })
  },
)
