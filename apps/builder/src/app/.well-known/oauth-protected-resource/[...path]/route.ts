import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { getPublicOriginFromRequest } from "@chatbotx.io/utils"
import { env } from "@/env"
import {
  getMcpPublicPath,
  getMcpPublicUrl,
  isMcpConnectorProfilePath,
  resolveMcpResourceForPath,
} from "@/features/mcp-oauth/lib/mcp-oauth"
import { resolveRequestTenantId } from "@/lib/tenant/request-tenant"

export const GET = async (
  request: Request,
  context: {
    params: Promise<{ path: string[] }>
  },
) => {
  const { path } = await context.params
  const resourcePath = `/${path.join("/")}`

  // Reseller custom domain: its own issuer and `/mcp` resource, default
  // profile only. Connector profiles are platform plugins, so they 404 here.
  if ((await resolveRequestTenantId()) !== ROOT_TENANT_ID) {
    const origin = getPublicOriginFromRequest(request)
    const customMcpPath = getMcpPublicPath(origin)
    if (
      !(
        resourcePath === customMcpPath ||
        resourcePath.startsWith(`${customMcpPath}/`)
      ) ||
      isMcpConnectorProfilePath(resourcePath, origin)
    ) {
      return new Response(null, { status: 404 })
    }
    return Response.json(
      {
        resource: resolveMcpResourceForPath(resourcePath, origin),
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  }

  const mcpUrl = new URL(getMcpPublicUrl())
  const mcpPath = getMcpPublicPath()
  if (
    !mcpPath ||
    mcpUrl.origin !== new URL(env.NEXT_PUBLIC_BUILDER_URL).origin ||
    !(resourcePath === mcpPath || resourcePath.startsWith(`${mcpPath}/`))
  ) {
    return new Response(null, { status: 404 })
  }

  return Response.json(
    {
      resource: resolveMcpResourceForPath(resourcePath),
      authorization_servers: [env.BETTER_AUTH_URL],
      bearer_methods_supported: ["header"],
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}
