import { db } from "@chatbotx.io/database/client"
import {
  type PlatformFeatureFlags,
  type PlatformFeatureKey,
  ROOT_TENANT_ID,
  resolvePlatformFeatureFlags,
} from "@chatbotx.io/database/partials"
import { withCache } from "@chatbotx.io/redis"

/** Tag shared by a tenant row's cache entry and every write that must bust it. */
export const tenantIdCacheTag = (tenantId: string) => `tenant:${tenantId}`

/** One tenant row, cached under its id (the entry `tenantService.findById` reads). */
export const findTenantByIdCached = (tenantId: string) =>
  withCache(
    tenantIdCacheTag(tenantId),
    () => db.query.tenantModel.findFirst({ where: { id: tenantId } }),
    { tags: [tenantIdCacheTag(tenantId)] },
  )

/**
 * The platform switches (root tenant), every one resolved to a boolean. Kept
 * apart from `tenantService` so a feature that only checks a switch does not
 * load the tenant service's dependencies.
 */
export const getPlatformFeatureFlags =
  async (): Promise<PlatformFeatureFlags> => {
    const root = await findTenantByIdCached(ROOT_TENANT_ID)
    return resolvePlatformFeatureFlags(root?.platformFeatures)
  }

export const isPlatformFeatureEnabled = async (
  key: PlatformFeatureKey,
): Promise<boolean> => (await getPlatformFeatureFlags())[key]
