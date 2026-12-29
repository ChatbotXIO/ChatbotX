import "server-only"
import { getOriginFromHeader } from "@/lib/domain"
import { getBrokerOrigin } from "@/lib/oauth-broker"
import { resolveTenantCustomDomainOrigin } from "@/lib/provider-origin"

/**
 * The origin links are shared on. The origin the issuer is on wins: a member on
 * the builder URL gets a builder link, and a white-label member (already on
 * their tenant domain) gets a branded one. Only when the request carries no
 * origin (API/CLI/MCP calls) fall back to the tenant's custom domain, then the
 * broker.
 */
export const resolveConnectLinkOrigin = async (
  ownerId: string,
): Promise<string> =>
  (await getOriginFromHeader()) ||
  (await resolveTenantCustomDomainOrigin(ownerId)) ||
  getBrokerOrigin()

/** Absolute shareable URL. */
export const buildConnectLinkUrl = async (input: {
  token: string
  ownerId: string
}): Promise<string> =>
  new URL(
    `/connect-link/${input.token}`,
    await resolveConnectLinkOrigin(input.ownerId),
  ).toString()
