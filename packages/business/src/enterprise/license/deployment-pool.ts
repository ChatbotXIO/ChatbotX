import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"

const INSTALLATION_ID_KEY = "license.installationId"

/**
 * Stable per-installation id (uuid), generated once and kept across restores.
 * Read first: the id exists on every call but the very first, so the insert
 * runs only then.
 */
export const getInstallationId = async (): Promise<string> =>
  (await instanceSettingRepository.get(INSTALLATION_ID_KEY)) ??
  (await instanceSettingRepository.getOrCreate(
    INSTALLATION_ID_KEY,
    crypto.randomUUID(),
  ))
