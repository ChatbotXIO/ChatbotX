import { isEnterprise } from "@chatbotx.io/business"
import {
  getDeploymentLimitRows,
  getLastLicenseRefresh,
  getLicenseNotices,
  type LicenseNotice,
  licenseAdminService,
} from "@chatbotx.io/business/license/deployment"
import { cache } from "react"
import { assertPlatformSuperAdmin } from "@/lib/auth/assert-platform-super-admin"
import { logger } from "@/lib/log"

/**
 * The deployment limit rows, computed once per request: the admin layout's
 * notices and the license page's overview both need them.
 */
const getLimitRows = cache(() => getDeploymentLimitRows())

/** The last license refresh, read once per request for the same two callers. */
const getLastRefresh = cache(() => getLastLicenseRefresh())

/**
 * Deliberately NOT behind `assertEnterpriseFeatures`: this page is how an
 * expired or lapsed deployment gets back to a valid license.
 */
export const getLicenseOverview = cache(async () => {
  await assertPlatformSuperAdmin()
  if (!isEnterprise()) {
    return null
  }
  return await licenseAdminService.getOverview({
    limitRows: await getLimitRows(),
    lastRefresh: getLastRefresh,
  })
})

/**
 * License notices for the admin banner. Like the overview, never behind the
 * license gate: an expired license is exactly when admins need them. Fails
 * open (no banner) so a notice error never breaks the admin console.
 * Memoized per request. Called only by the admin layout, which has already
 * checked the platform super-admin, so it does not check again.
 */
export const getLicenseNoticesForAdmin = cache(
  async (): Promise<LicenseNotice[]> => {
    if (!isEnterprise()) {
      return []
    }
    try {
      return await getLicenseNotices({
        limitRows: await getLimitRows(),
        lastRefresh: getLastRefresh,
      })
    } catch (err) {
      logger.warn({ err }, "license: could not load admin notices")
      return []
    }
  },
)
