import { mcpOAuthService } from "@chatbotx.io/business"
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
  const origin = isWhiteLabel ? await resolveMcpHostOrigin() : null
  let connect: { builderUrl: string; mcpUrl: string } | null = null
  if (!isWhiteLabel) {
    connect = { builderUrl: env.BETTER_AUTH_URL, mcpUrl: getMcpPublicUrl() }
  } else if (origin) {
    connect = { builderUrl: origin, mcpUrl: getMcpPublicUrl(origin) }
  }

  return (
    <ManageMcpConnector
      connect={connect}
      grants={grants.map(toMcpOAuthGrantDto)}
      isWhiteLabel={isWhiteLabel}
      workspaceId={workspaceId}
    />
  )
}
