import { db } from "@chatbotx.io/database/client"
import { ADS_ATTENTION_ACCOUNT_SUBJECT } from "@chatbotx.io/database/partials"
import {
  adsAttentionGateRepository,
  adsAttentionReadRepository,
} from "@chatbotx.io/database/repositories"
import {
  setLocalLockTimeout,
  setLocalStatementTimeout,
  setLocalTransactionTimeout,
} from "@chatbotx.io/database/statement-timeout"
import { logger } from "../logger"
import { judgePaymentMethod } from "../messaging-ads/account-blocker"
import { ATTENTION_RULES, type AttentionVerdict } from "./classification"
import { isAdsAttentionEnabled } from "./keys"
import { writeSubjectVerdicts } from "./writer"

/** The `paymentBlocker` verdict of each confirmed payment method state; unknown writes nothing. */
const PAYMENT_BLOCKER_VERDICT = {
  missing: { state: "failing", reasonCode: "noPaymentMethod" },
  present: { state: "healthy" },
  unknown: { state: "unknown" },
} as const satisfies Record<
  ReturnType<typeof judgePaymentMethod>,
  AttentionVerdict
>

/**
 * Records what a live read of a Meta ad account (the one the ad wizard, the
 * ad create path and `ads.checkAdAccount` make, on a cache miss or a forced
 * refresh) says about its payment method, as the account's `paymentBlocker`
 * item: opened only on a confirmed missing payment method, resolved on a
 * confirmed present one (owner decision 12). In one short transaction under
 * the purge fence and the account's gate, never waiting for it (a busy
 * account is left to the next live read), and only for an account the
 * inventory holds. Best effort: a failure is logged, the read goes on.
 */
export async function recordLivePaymentObservation(input: {
  workspaceId: string
  adAccountId: string
  details: Parameters<typeof judgePaymentMethod>[0]
  now: Date
}): Promise<void> {
  const verdict = PAYMENT_BLOCKER_VERDICT[judgePaymentMethod(input.details)]
  if (
    verdict.state === "unknown" ||
    !(isAdsAttentionEnabled() && ATTENTION_RULES.meta.isEnabled)
  ) {
    return
  }
  const key = {
    workspaceId: input.workspaceId,
    network: "meta" as const,
    adAccountKey: input.adAccountId,
  }
  try {
    await db.transaction(async (tx) => {
      await setLocalStatementTimeout(tx, "5s")
      await setLocalLockTimeout(tx, "2s")
      await setLocalTransactionTimeout(tx, "8s")
      const gateAttempt = await adsAttentionGateRepository.tryLockAccountGate(
        key,
        tx,
      )
      if (
        gateAttempt !== "locked" ||
        !(await adsAttentionReadRepository.findAccountForCheck(key, tx))
      ) {
        return
      }
      await writeSubjectVerdicts(
        tx,
        key,
        [
          {
            subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
            kind: "paymentBlocker",
            verdict,
          },
        ],
        { observedAt: input.now, source: "liveCheck" },
      )
    })
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId, adAccountKey: input.adAccountId },
      "Ads attention payment observation was not recorded",
    )
  }
}
