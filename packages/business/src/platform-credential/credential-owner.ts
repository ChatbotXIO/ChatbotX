import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { tenantService } from "../enterprise/tenant/service"
import { notFoundException } from "../errors"
import { workspaceService } from "../workspace/service"

type CredentialOwnerWorkspace = Pick<WorkspaceModel, "ownerId" | "tenantId">

/**
 * The `User.id` whose platform credentials apply to a workspace: its tenant's
 * owner when it belongs to a reseller tenant, else its direct owner. Provider
 * agnostic: Google Ads, WhatsApp, social accounts and platform AI keys all use
 * it. It falls back to `workspace.ownerId` when the tenant row is missing, so
 * callers that must never reach a ChatbotX credential for a reseller workspace
 * test `workspace.tenantId` themselves.
 *
 * Derived from the workspace only — never from the request host — so the
 * builder and the worker always resolve the same credential for the same
 * workspace (the builder's host-first `resolvePlatformOwnerId` is request-only).
 */
export const resolveCredentialOwnerIdForWorkspace = async (
  workspaceId: string,
  loadedWorkspace?: CredentialOwnerWorkspace,
): Promise<string> => {
  const workspace =
    loadedWorkspace ??
    (await workspaceService.find({ where: { id: workspaceId } }))
  if (!workspace) {
    throw notFoundException("Workspace not found")
  }
  if (workspace.tenantId !== ROOT_TENANT_ID) {
    const tenant = await tenantService.findById(workspace.tenantId)
    if (tenant?.ownerId) {
      return tenant.ownerId
    }
  }
  return workspace.ownerId
}
