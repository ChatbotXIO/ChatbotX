import { tenantService, workspaceService } from "@chatbotx.io/business"
import type { HiddenFeature } from "@chatbotx.io/database/partials"
import { cache } from "react"

/**
 * The white-label features hidden for a workspace (`Tenant.hiddenFeatures`,
 * platform ∪ the workspace's own active tenant), resolved once per request: the
 * workspace layout (sidebar) and the Ads route guards share this one read.
 * A UI gate, never authorization (AGENTS.md invariant 18).
 */
export const resolveHiddenFeatures = cache(
  async (workspaceId: string): Promise<ReadonlySet<HiddenFeature>> => {
    const { tenantId } = await workspaceService.findById({ id: workspaceId })
    return await tenantService.resolveHiddenFeatures({ tenantId })
  },
)
