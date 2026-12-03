import { BroadcastRestrictedFilterException } from "@chatbotx.io/business/errors"
import type { BroadcastRestrictedFilterOutcome } from "../lib/broadcast-restricted-filter"

/**
 * Turns the service's refusal of a restricted audience filter into a typed
 * outcome, for create, edit, clone and resend alike; every other error keeps
 * propagating.
 */
export async function withBroadcastRestrictedFilterOutcome<T>(
  run: () => Promise<T>,
): Promise<T | BroadcastRestrictedFilterOutcome> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof BroadcastRestrictedFilterException) {
      return { outcome: "restrictedFilter" }
    }
    throw error
  }
}
