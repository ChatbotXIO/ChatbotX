import { adsSettingsRepository } from "@chatbotx.io/database/repositories/ads-settings"
import type { SpendGuardRails } from "./entity-change-schema"
import {
  DEFAULT_SPEND_WARNING_RATIO,
  type SpendGuardSettings,
} from "./spend-guard"

/**
 * The read side of the workspace's spend guard rails (`AdsSettings`). Kept apart
 * from `setSpendGuardRails` (which audits) so the turn-on paths, reachable from
 * the Edge-safe barrel, never import the audit context (`node:async_hooks`).
 */

/** The workspace's spend guard rails, defaults filled in. */
export async function getSpendGuardRails(
  workspaceId: string,
): Promise<SpendGuardRails> {
  const row = await adsSettingsRepository.findSettings(workspaceId)
  return {
    warningRatio: row?.spendWarningRatio ?? DEFAULT_SPEND_WARNING_RATIO,
    isDefaultRatio: row?.spendWarningRatio == null,
    maximums: row?.spendMaximums ?? {},
  }
}

/** What the guard evaluation reads: the ratio and the maximums. */
export const guardSettingsOf = (
  rails: SpendGuardRails,
): SpendGuardSettings => ({
  warningRatio: rails.warningRatio,
  maximums: rails.maximums,
})
