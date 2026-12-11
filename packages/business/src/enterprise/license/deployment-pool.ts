import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"

/** Stable per-installation id (uuid), generated once and kept across restores. */
export const getInstallationId = (): Promise<string> =>
  instanceSettingRepository.getOrCreate(
    "license.installationId",
    crypto.randomUUID(),
  )

export { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
