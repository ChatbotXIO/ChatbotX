import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import { BaseService } from "../base.service"
import { tenantService } from "../enterprise/tenant/service"
import { workspaceService } from "../workspace/service"
import { type RouteBinding, readRouteBindingAppId } from "./route-ownership"

class WebhookRouteService extends BaseService {
  /**
   * A channel account's binding as the system holds it now, which a delivery's route is judged
   * against: the workspace it is connected to, the app it was connected through, and who owns
   * the workspace and its reseller tenant. Null when the workspace is gone. Both reads are
   * cached.
   */
  async resolveBinding(account: {
    workspaceId: string
    integrationId: string
    auth: unknown
  }): Promise<RouteBinding | null> {
    const workspace = await workspaceService.find({
      where: { id: account.workspaceId },
    })
    if (!workspace) {
      return null
    }
    const tenant =
      workspace.tenantId === ROOT_TENANT_ID
        ? undefined
        : await tenantService.findById(workspace.tenantId)
    return {
      workspaceId: account.workspaceId,
      integrationId: account.integrationId,
      pageAppId: readRouteBindingAppId(account.auth),
      workspaceOwnerId: workspace.ownerId,
      tenantOwnerId: tenant?.ownerId ?? null,
    }
  }
}

export const webhookRouteService = new WebhookRouteService()
