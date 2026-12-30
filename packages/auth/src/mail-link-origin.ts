import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { getPublicOriginFromRequest } from "@chatbotx.io/utils"
import { getBuilderOrigin } from "./keys"
import { logger } from "./logger"
import { getTenantId, resolveTenantByDomain } from "./tenant-context"

/**
 * The origin a mailed auth link may point to. The request's host comes from
 * headers the client controls (`Forwarded`, `X-Forwarded-Host`, `Host`), and
 * the link carries a token, so it is used only when it is an active custom
 * domain of the tenant this request is bound to, over `https` on the default
 * port. Everything else, the builder host included, gets the configured builder
 * origin.
 */
export async function resolveMailLinkOrigin(request: Request): Promise<string> {
  const builderOrigin = getBuilderOrigin()
  const requested = URL.parse(getPublicOriginFromRequest(request))
  if (requested?.host === new URL(builderOrigin).host) {
    return builderOrigin
  }

  // A bare host only: `x@evil.example` parses here as `evil.example`, while the
  // builder proxy ignores it and binds the request to the root tenant.
  if (
    requested?.href === `${requested?.origin}/` &&
    requested.protocol === "https:" &&
    !requested.port
  ) {
    const tenantId = await resolveTenantByDomain(requested.hostname)
    if (tenantId !== ROOT_TENANT_ID && tenantId === getTenantId()) {
      return requested.origin
    }
  }

  logger.warn(
    { host: requested?.host, tenantId: getTenantId() },
    "Mail link uses the builder origin, not the requested host",
  )
  return builderOrigin
}

/**
 * Move a better-auth link onto `origin`. Only its path and query are kept:
 * better-auth's own base URL may itself be derived from the request.
 */
export function toMailLink(url: string, origin: string): string {
  const { pathname, search } = new URL(url)
  return Object.assign(new URL(origin), { pathname, search }).toString()
}
