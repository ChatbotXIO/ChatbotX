import {
  resolveCredentialOwnerIdForWorkspace,
  tenantService,
  workspaceService,
} from "@chatbotx.io/business"
import type { HiddenFeature } from "@chatbotx.io/database/partials"
import { cache } from "react"

/**
 * The white-label features hidden for a workspace (`Tenant.hiddenFeatures`,
 * platform ∪ the owner's active tenant), resolved once per request: the
 * workspace layout (sidebar) and the Ads route guards share this one read.
 * The owner is workspace-derived, the same one `resolveOwnerForWorkspace` and
 * the API twins use. A UI gate, never authorization (AGENTS.md invariant 18).
 */
export const resolveHiddenFeatures = cache(
  async (workspaceId: string): Promise<ReadonlySet<HiddenFeature>> => {
    const workspace = await workspaceService.find({
      where: { id: workspaceId },
    })
    return await tenantService.resolveHiddenFeatures(
      await resolveCredentialOwnerIdForWorkspace(
        workspaceId,
        workspace ?? undefined,
      ),
      workspace?.tenantId,
    )
  },
)
