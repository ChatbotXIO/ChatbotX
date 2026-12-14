import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"

/** Names the chain of a deployment activated by code (no `LICENSE_KEY`). */
const ANCHOR_LICENSE_ID_KEY = "license.anchorLicenseId"

export const readAnchorLicenseId = (): Promise<string | undefined> =>
  instanceSettingRepository.get(ANCHOR_LICENSE_ID_KEY)

type ClaimAnchorResult = { status: "claimed" | "already_activated" }

/**
 * Pins this deployment to `licenseId`. Only the first activation wins; a
 * different anchor already in place writes nothing. The caller stores the
 * token afterwards (`storeLicenseTokenIfNewer`): an anchor without a token is
 * recoverable, as activating again is then allowed.
 */
export const claimAnchor = async (
  licenseId: string,
): Promise<ClaimAnchorResult> => {
  const winner = await instanceSettingRepository.getOrCreate(
    ANCHOR_LICENSE_ID_KEY,
    licenseId,
  )
  return { status: winner === licenseId ? "claimed" : "already_activated" }
}
