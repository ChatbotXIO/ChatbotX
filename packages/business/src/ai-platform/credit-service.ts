import {
  type AiCredits,
  userQuotaRepository,
} from "@chatbotx.io/database/repositories"
import { AiPlatformError, type PlatformAiBilling } from "./types"

export type { AiCredits } from "@chatbotx.io/database/repositories"

// Read-only preflight. Dispatch is authorized separately in Charge.begin.
const nonzeroDigit = /[1-9]/
export const positiveCredits = (remaining: string) =>
  !remaining.startsWith("-") && nonzeroDigit.test(remaining)
class AiPlatformCreditService {
  /**
   * `{limit, used, remaining}` as exact numeric strings, straight from the
   * database (`remaining` computed in SQL, may be slightly negative).
   * `undefined` when the owner has no `UserQuota` row.
   */
  getCredits(ownerId: string): Promise<AiCredits | undefined> {
    return userQuotaRepository.getAiCredits(ownerId)
  }

  /**
   * Refuses to start a run when the owner has no AI credits left
   * (combined monthly and lifetime balance ≤ 0, or no `UserQuota` row):
   * `AiPlatformError("creditsExhausted")`, before any provider call. A free
   * grant (the owner holds the key) is never refused. Used before queueing work;
   * the run may then go slightly negative (no reservation).
   */
  async assertCanStart(
    billing: Pick<PlatformAiBilling, "ownerId" | "free">,
  ): Promise<void> {
    if (billing.free) {
      return
    }
    const credits = await this.getCredits(billing.ownerId)
    if (!(credits && positiveCredits(credits.remaining))) {
      throw new AiPlatformError("creditsExhausted")
    }
  }
}

export const aiPlatformCreditService = new AiPlatformCreditService()
