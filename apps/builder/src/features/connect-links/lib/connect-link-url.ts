import "server-only"
import { getOriginFromHeader } from "@/lib/domain"
import { getBrokerOrigin } from "@/lib/oauth-broker"
import { resolveTenantCustomDomainOrigin } from "@/lib/provider-origin"

/**
 * Absolute shareable URL. The tenant's custom domain wins so a white-label
 * client never sees the platform host; otherwise the request origin, then the
 * broker origin.
 */
export const buildConnectLinkUrl = async (input: {
  token: string
  ownerId: string
}): Promise<string> => {
  const origin =
    (await resolveTenantCustomDomainOrigin(input.ownerId)) ||
    (await getOriginFromHeader()) ||
    getBrokerOrigin()
  return new URL(`/connect-link/${input.token}`, origin).toString()
}
