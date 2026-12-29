import { facebookLeadAdsLeadService } from "@chatbotx.io/business"
import { logger } from "../../../lib/logger"

/** How often a running attempt proves it is alive; the receipt engine waits 5 minutes for one. */
export const LEAD_HEARTBEAT_INTERVAL_MS = 30_000

/** The receipt engine took the lead over (or the claim is gone): the attempt must stop silently. */
export class LeadAttemptSupersededError extends Error {
  constructor() {
    super("lead attempt was superseded")
    this.name = "LeadAttemptSupersededError"
  }
}

/**
 * The first processor's side of the handover to the receipt engine: a heartbeat on the claim
 * while the attempt runs, and a check before every mutating step that the attempt still owns
 * its claim. The check-then-write gap is the stated residual of a wedged-but-alive worker.
 * Call `stop` in a `finally`.
 */
export const startLegacyAttempt = (claimId: string) => {
  const timer = setInterval(() => {
    facebookLeadAdsLeadService
      .touchHeartbeat({ id: claimId })
      .catch((err: unknown) => {
        logger.warn({ err, claimId }, "processLeadgen: heartbeat failed")
      })
  }, LEAD_HEARTBEAT_INTERVAL_MS)
  timer.unref()

  return {
    stop: () => clearInterval(timer),
    assertCurrent: async (): Promise<void> => {
      if (
        !(await facebookLeadAdsLeadService.isAttemptCurrent({ id: claimId }))
      ) {
        throw new LeadAttemptSupersededError()
      }
    },
  }
}
