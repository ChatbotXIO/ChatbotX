import { isEnterprise } from "@chatbotx.io/business"
import { licenseAdminService } from "@chatbotx.io/business/license/deployment"
import { assertPlatformSuperAdmin } from "@/lib/auth/assert-platform-super-admin"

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
