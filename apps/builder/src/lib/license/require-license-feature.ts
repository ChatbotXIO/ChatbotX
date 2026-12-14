import { hasLicenseFeature } from "@chatbotx.io/business"
import type { LicenseFeature } from "@chatbotx.io/business/license/schema"
import { notFound } from "next/navigation"

/**
 * Page/layout gate for one licensed feature. A missing feature renders the
 * same not-found as the `(enterprise)` route groups (the existing locked
 * state), never a 403 from the guarded query underneath.
 */
export const requireLicenseFeature = async (
  feature: LicenseFeature,
): Promise<void> => {
  if (!(await hasLicenseFeature(feature))) {
    notFound()
  }
}
