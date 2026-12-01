import { getMcpAuthorizationServerMetadata } from "@chatbotx.io/auth"
import { resolveMcpHostOrigin } from "@/features/mcp-oauth/lib/mcp-oauth"
import { auth } from "@/lib/auth/auth"
import { getMcpAuthForHost } from "@/lib/auth/auth-instances"

// On a reseller custom domain the issuer, endpoints and resource are that
// domain's own, served by its per-domain instance; the platform host keeps the
// default instance.
export const GET = async (request: Request) => {
  const hostAuth = await getMcpAuthForHost(await resolveMcpHostOrigin(request))
  return await getMcpAuthorizationServerMetadata(hostAuth ?? auth)(request)
}
