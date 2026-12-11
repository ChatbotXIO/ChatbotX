import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"
import {
  type LicenseLimitKey,
  type ResolvedLicenseLimit,
  resolveLicenseLimit,
} from "./schema"
import { getLicense, isLicenseEntitled } from "./service"

/** The enforced limit of one key; `null` without an entitled license. */
export const getDeploymentLimit = async (
  key: LicenseLimitKey,
): Promise<ResolvedLicenseLimit | null> => {
  const license = await getLicense()
  return isLicenseEntitled(license.state)
    ? resolveLicenseLimit(license, key)
    : null
}

/** Stable per-installation id (uuid), generated once and kept across restores. */
export const getInstallationId = (): Promise<string> =>
  instanceSettingRepository.getOrCreate(
    "license.installationId",
    crypto.randomUUID(),
  )

export { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
