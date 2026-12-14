import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"
import { licenseRepository } from "@chatbotx.io/database/repositories/license"

/** Names the chain of a deployment activated by code (no `LICENSE_KEY`). */
const ANCHOR_LICENSE_ID_KEY = "license.anchorLicenseId"

export const readAnchorLicenseId = (): Promise<string | undefined> =>
  instanceSettingRepository.get(ANCHOR_LICENSE_ID_KEY)

export type ClaimAnchorResult = { status: "claimed" | "already_activated" }

/**
 * Pins this deployment to `licenseId` and stores its token. Only the first
 * activation wins; a different anchor already in place writes nothing.
 */
export const claimAnchor = async (input: {
  licenseId: string
  token: string
  expiresAt: Date
}): Promise<ClaimAnchorResult> => {
  const existing = await readAnchorLicenseId()
  if (existing && existing !== input.licenseId) {
    return { status: "already_activated" }
  }
  // Token first: an anchor must never name a license with no stored token, or
  // the deployment could neither run on it nor activate again.
  await licenseRepository.upsert(input)
  const winner = await instanceSettingRepository.getOrCreate(
    ANCHOR_LICENSE_ID_KEY,
    input.licenseId,
  )
  return {
    status: winner === input.licenseId ? "claimed" : "already_activated",
  }
}
