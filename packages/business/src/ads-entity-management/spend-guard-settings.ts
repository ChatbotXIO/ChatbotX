import { adsSettingsRepository } from "@chatbotx.io/database/repositories/ads-settings"
import { metaCurrencyDecimals } from "@chatbotx.io/integration-facebook-ads"
import { auditService } from "../audit/service"
import { ChatbotXException } from "../errors"
import type {
  SetSpendGuardRailsInput,
  SpendGuardRails,
} from "./entity-change-schema"
import {
  DEFAULT_SPEND_WARNING_RATIO,
  parseAmount,
  type SpendGuardSettings,
} from "./spend-guard"

/** The workspace's spend guard rails (`AdsSettings`), defaults filled in. */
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

/** A maximum the workspace's currency cannot carry (more decimals than its offset, or zero) is refused when saved, never stored to be ignored later. */
function assertMaximumsRepresentable(
  maximums: SetSpendGuardRailsInput["maximums"],
): void {
  for (const [currency, amount] of Object.entries(maximums ?? {})) {
    if (amount === null) {
      continue
    }
    const units = parseAmount(amount, metaCurrencyDecimals(currency))
    if (units === null || units === 0n) {
      throw new ChatbotXException(
        `The maximum for ${currency} must be more than zero and use at most ${metaCurrencyDecimals(currency)} decimals`,
        "invalidSpendMaximum",
        400,
      )
    }
  }
}

/**
 * Saves the rails: a key left out keeps its value, `null` ratio returns to the
 * default, a currency set to `null` loses its maximum (merged under the row's
 * lock, so saves for different currencies never undo each other).
 */
export async function setSpendGuardRails(
  workspaceId: string,
  input: SetSpendGuardRailsInput,
  actor: { userId?: string } = {},
): Promise<SpendGuardRails> {
  assertMaximumsRepresentable(input.maximums)
  await adsSettingsRepository.changeSpendGuardRails({
    workspaceId,
    warningRatio: input.warningRatio,
    maximums: input.maximums,
  })
  const saved = await getSpendGuardRails(workspaceId)
  await auditService.record({
    action: "update",
    detail: `ads spend guard rails: ${JSON.stringify({
      warningRatio: saved.warningRatio,
      maximums: saved.maximums,
    })}`,
    workspaceId,
    ...(actor.userId ? { userId: actor.userId, source: "builder" } : {}),
  })
  return saved
}
