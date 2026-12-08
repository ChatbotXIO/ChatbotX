import { resolveTenantByDomain } from "@chatbotx.io/auth/tenant"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { env } from "@/env"
import {
  getMcpPublicPath,
  getMcpPublicUrl,
  isMcpConnectorProfilePath,
  isUnderPath,
  resolveMcpHostOrigin,
  resolveMcpResourceForPath,
} from "@/features/mcp-oauth/lib/mcp-oauth"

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
  // Tenant and origin come from the same host so they cannot disagree.
  const origin = await resolveMcpHostOrigin(request)
  const tenantId = await resolveTenantByDomain(new URL(origin).hostname)
  if (tenantId !== ROOT_TENANT_ID) {
    // Custom domains are served on the default port only (see
    // `getMcpAuthForHost`), so a port-qualified origin has no issuer.
    if (new URL(origin).port !== "") {
      return new Response(null, { status: 404 })
    }
    let customMcpUrl: string
    try {
      customMcpUrl = getMcpPublicUrl(origin)
    } catch {
      // A non-loopback http: origin has no valid MCP resource.
      return new Response(null, { status: 404 })
    }
    if (
      !isUnderPath(resourcePath, getMcpPublicPath(origin)) ||
      isMcpConnectorProfilePath(resourcePath, origin)
    ) {
      return new Response(null, { status: 404 })
    }
    return Response.json(
      {
        resource: customMcpUrl,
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
    !isUnderPath(resourcePath, mcpPath)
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
