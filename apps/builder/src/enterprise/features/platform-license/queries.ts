import { isEnterprise } from "@chatbotx.io/business"
import {
  getLicenseNotices,
  type LicenseNotice,
  licenseAdminService,
} from "@chatbotx.io/business/license/deployment"
import { assertPlatformSuperAdmin } from "@/lib/auth/assert-platform-super-admin"
import { logger } from "@/lib/log"

/**
 * Deliberately NOT behind `assertEnterpriseFeatures`: this page is how an
 * expired or lapsed deployment gets back to a valid license.
 */
export async function getLicenseOverview() {
  await assertPlatformSuperAdmin()
  if (!isEnterprise()) {
    return null
  }
  return licenseAdminService.getOverview()
}

/**
 * License notices for the admin banner. Like the overview, never behind the
 * license gate: an expired license is exactly when admins need them. Fails
 * open (no banner) so a notice error never breaks the admin console.
 */
export async function getLicenseNoticesForAdmin(): Promise<LicenseNotice[]> {
  await assertPlatformSuperAdmin()
  try {
    return await getLicenseNotices()
  } catch (err) {
    logger.warn({ err }, "license: could not load admin notices")
    return []
  }
}
