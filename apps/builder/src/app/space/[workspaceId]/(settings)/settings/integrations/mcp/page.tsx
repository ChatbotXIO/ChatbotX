import { mcpOAuthService } from "@chatbotx.io/business"
import { isWorkspaceAdminMember } from "@chatbotx.io/business/workspace-member/predicates"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { env } from "@/env"
import {
  getMcpPublicUrl,
  resolveMcpHostOrigin,
} from "@/features/mcp-oauth/lib/mcp-oauth"
import { ManageMcpConnector } from "@/features/mcp-oauth/manage-mcp-connector"
import { toMcpOAuthGrantDto } from "@/features/mcp-oauth/schema/grant-dto"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { resolveRequestTenantId } from "@/lib/tenant/request-tenant"

const resolveWhiteLabelConnect = async (): Promise<{
  builderUrl: string
  mcpUrl: string
} | null> => {
  const origin = await resolveMcpHostOrigin()
  try {
    return { builderUrl: origin, mcpUrl: getMcpPublicUrl(origin) }
  } catch {
    // A non-loopback http: origin has no valid MCP resource.
    return null
  }
}

export default async function McpConnectorSettingsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }

  const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (!userAndWorkspace) {
    notFound()
  }

  const tenantId = await resolveRequestTenantId()
  const grants = await mcpOAuthService.listGrantsForUser({
    tenantId,
    userId: userAndWorkspace.user.id,
  })
  // The platform host connects to the platform MCP endpoint. A white-label
  // domain connects to its own origin (its own issuer and `/mcp` resource);
  // `resolveRequestTenantId` is root unless the domain and tenant are active,
  // so a disabled domain or suspended tenant keeps the "not available" notice.
  const isWhiteLabel = tenantId !== ROOT_TENANT_ID
  const connect = isWhiteLabel
    ? await resolveWhiteLabelConnect()
    : { builderUrl: env.BETTER_AUTH_URL, mcpUrl: getMcpPublicUrl() }

  // Same bar as the setter: an admin, and never a support session.
  const canChangeDeletes =
    !userAndWorkspace.isSupportSession &&
    isWorkspaceAdminMember(userAndWorkspace.targetWorkspaceMember)

  return (
    <ManageMcpConnector
      canChangeDeletes={canChangeDeletes}
      connect={connect}
      deletesAllowed={
        userAndWorkspace.targetWorkspace.mcpConnectorDeletesAllowed
      }
      grants={grants.map(toMcpOAuthGrantDto)}
      isWhiteLabel={isWhiteLabel}
      workspaceId={workspaceId}
    />
  )
}
