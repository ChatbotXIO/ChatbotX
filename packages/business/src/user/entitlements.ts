import type { LicenseFeature } from "../enterprise/license/schema"
import {
  getLicenseStatus,
  isLicenseEntitled,
} from "../enterprise/license/service"
import { ChatbotXException } from "../errors"
import { isCloud, isEnterprise } from "../keys"
import { logger } from "../logger"

/**
 * Whether the current edition unlocks branding, email templates, and platform
 * help links. Both cloud and self-hosted enterprise must present a valid
 * license — or one still inside its post-expiry grace window (`LICENSE_GRACE_PERIOD_DAYS`) — setting
 * NEXT_PUBLIC_EDITION alone never unlocks features.
 */
export const hasEnterpriseFeatures = async (): Promise<boolean> => {
  if (!(isCloud() || isEnterprise())) {
    return false
  }

  const license = await getLicenseStatus()
  return isLicenseEntitled(license.state)
}

/**
 * {@link hasEnterpriseFeatures} and every {@link hasLicenseFeature} from one
 * license read, for a caller that needs several flags at once.
 */
export const getLicenseEntitlements = async (): Promise<{
  enterprise: boolean
  has: (feature: LicenseFeature) => boolean
}> => {
  if (!(isCloud() || isEnterprise())) {
    return { enterprise: false, has: () => false }
  }
  const license = await getLicenseStatus()
  const entitled = isLicenseEntitled(license.state)
  return {
    enterprise: entitled,
    has: (feature) => entitled && license.features.includes(feature),
  }
}

export const enterpriseFeatureRequiredException = () =>
  new ChatbotXException(
    "This feature requires an enterprise license",
    "enterpriseFeatureRequired",
    403,
  )

/**
 * Server-side guard for enterprise-only mutations and queries. Throws a 403
 * ChatbotXException when the deployment has no valid license, so it works in
 * server actions, oRPC handlers, and plain queries alike.
 */
export const assertEnterpriseFeatures = async (): Promise<void> => {
  if (!(await hasEnterpriseFeatures())) {
    throw enterpriseFeatureRequiredException()
  }
}

/**
 * Whether the license unlocks one feature (`sso`, `customBranding`,
 * `auditLog`, …): an entitled license (`valid`, `grace`) whose signed
 * `features` claim lists it. Outside cloud / enterprise it is always false.
 * Never use it for platform-admin access: admins sign in with a password,
 * which no license gates.
 */
export const hasLicenseFeature = async (
  feature: LicenseFeature,
): Promise<boolean> => {
  if (!(isCloud() || isEnterprise())) {
    return false
  }
  const license = await getLicenseStatus()
  return isLicenseEntitled(license.state) && license.features.includes(feature)
}

/**
 * Whether this deployment bills its own users: always on cloud, and on a
 * self-hosted Enterprise deployment only with an entitled license listing
 * `billing`. It gates every server-side billing path; reseller features stay
 * on `isCloud()`.
 */
export const isBillingEnabled = async (): Promise<boolean> => {
  if (isCloud()) {
    return true
  }
  if (!isEnterprise()) {
    return false
  }
  const license = await getLicenseStatus()
  const enabled =
    isLicenseEntitled(license.state) && license.features.includes("billing")
  // A deployment with no license at all is a normal community install; any
  // other non-entitled state is a license problem the operator should see.
  if (!enabled && license.state !== "missing") {
    logger.warn(
      { state: license.state, error: license.error },
      "billing is off: the license is not entitled to the billing feature",
    )
  }
  return enabled
}

/** {@link hasLicenseFeature} as a guard: throws the same 403 as `assertEnterpriseFeatures`. */
export const assertLicenseFeature = async (
  feature: LicenseFeature,
): Promise<void> => {
  if (!(await hasLicenseFeature(feature))) {
    throw enterpriseFeatureRequiredException()
  }
}
