import { MAX_ACTIVE_CONVERSION_EVENT_IMPORTS } from "@chatbotx.io/database/partials"
import { isImportActive } from "./import-progress"

type ImportRef = {
  status: Parameters<typeof isImportActive>[0]
  destinationKey: string | null
  dryRun: boolean
}

export type ImportBlocker = "destinationBusy" | "workspaceBusy"

/**
 * Why a new import cannot start now: one real import per destination at a time,
 * three imports of any kind per workspace. The server decides again at the
 * click; this tells the seller before they upload.
 */
export function importBlockerFor(
  imports: readonly ImportRef[],
  destinationKey: string | null,
): ImportBlocker | null {
  const active = imports.filter(({ status }) => isImportActive(status))
  if (active.length >= MAX_ACTIVE_CONVERSION_EVENT_IMPORTS) {
    return "workspaceBusy"
  }
  if (
    destinationKey !== null &&
    active.some(
      (item) => !item.dryRun && item.destinationKey === destinationKey,
    )
  ) {
    return "destinationBusy"
  }
  return null
}
