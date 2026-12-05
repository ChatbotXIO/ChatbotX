import "server-only"
import { getOriginFromHeader } from "@/lib/domain"
import { getBrokerOrigin } from "@/lib/oauth-broker"
import { resolveTenantCustomDomainOrigin } from "@/lib/provider-origin"

/**
 * Absolute shareable URL. The origin the issuer is on wins: a member on the
 * builder URL gets a builder link, and a white-label member (already on their
 * tenant domain) gets a branded one. Only when the request carries no origin
 * (API/CLI/MCP calls) fall back to the tenant's custom domain, then the broker.
 */
export const buildConnectLinkUrl = async (input: {
  token: string
  ownerId: string
}): Promise<string> => {
  const origin =
    (await getOriginFromHeader()) ||
    (await resolveTenantCustomDomainOrigin(input.ownerId)) ||
    getBrokerOrigin()
  return new URL(`/connect-link/${input.token}`, origin).toString()
}
