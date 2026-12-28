import { cacheConnections } from "@chatbotx.io/redis"
import {
  type AiCreditAlert,
  aiCreditAlertChannels,
  NotificationJobAction,
  type NotificationJobNotifyAiCredit,
  notificationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../logger"

/** A balance that just dropped below this many credits ($0.50) is "low". */
export const LOW_AI_CREDIT_THRESHOLD = 500

const ALERT_CLAIM_TTL_SECONDS = 24 * 60 * 60
const MICRO_CREDITS_PER_CREDIT = 1_000_000n

/**
 * Retries for about an hour (30 s doubling, 8 attempts). No later debit crosses
 * the same level again, so an alert lost to a short SMTP or push outage would
 * never be sent.
 */
const ALERT_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: "exponential", delay: 30_000 },
}

type CreditAlertJob = NotificationJobNotifyAiCredit["data"]

/** Exact integer value of a balance (`numeric(23,6)` as text) or a charge (3 decimals). */
const toMicroCredits = (credits: string): bigint => {
  const negative = credits.startsWith("-")
  const [whole, fraction = ""] = credits.slice(negative ? 1 : 0).split(".")
  const value =
    BigInt(whole) * MICRO_CREDITS_PER_CREDIT + BigInt(fraction.padEnd(6, "0"))
  return negative ? -value : value
}

/**
 * The level one debit crossed, if any. `remaining` is what that debit's own
 * `UPDATE … RETURNING` returned, so of two concurrent debits only the one that
 * crossed a level sees it. A debit crossing both levels is only `exhausted`.
 */
const resolveCrossedLevel = (debit: {
  remaining: string
  creditsCharged: string
}): AiCreditAlert | null => {
  const after = toMicroCredits(debit.remaining)
  const before = after + toMicroCredits(debit.creditsCharged)
  if (after <= 0n) {
    return before > 0n ? "exhausted" : null
  }
  const threshold = BigInt(LOW_AI_CREDIT_THRESHOLD) * MICRO_CREDITS_PER_CREDIT
  return before >= threshold && after < threshold ? "low" : null
}

const claimKey = ({
  alert,
  channel,
  ownerId,
}: Pick<CreditAlertJob, "alert" | "channel" | "ownerId">): string =>
  `ai-credit-alert:${alert}:${channel}:${ownerId}`

/** Gives back the 24-hour claim of an alert that was never delivered. */
export const releaseAiCreditAlert = async (
  job: CreditAlertJob,
): Promise<void> => {
  const client = await cacheConnections.useExisting()
  await client.del(claimKey(job))
}

/** Claims the alert for 24 hours, then queues it. The claim is what dedupes, so the job needs no id. */
const enqueueAlert = async (job: CreditAlertJob): Promise<void> => {
  const client = await cacheConnections.useExisting()
  const claimed = await client.set(
    claimKey(job),
    "1",
    "EX",
    ALERT_CLAIM_TTL_SECONDS,
    "NX",
  )
  if (claimed !== "OK") {
    return
  }
  try {
    await notificationQueue.add(
      NotificationJobAction.notifyAiCredit,
      { type: NotificationJobAction.notifyAiCredit, data: job },
      ALERT_JOB_OPTIONS,
    )
  } catch (err) {
    await releaseAiCreditAlert(job).catch((releaseErr: unknown) => {
      logger.error(
        { err: releaseErr, ownerId: job.ownerId, alert: job.alert },
        "ai-credit: could not release the claim of an alert that was not queued",
      )
    })
    throw err
  }
}

const enqueueCrossedLevel = async (debit: {
  ownerId: string
  workspaceId: string
  remaining: string
  creditsCharged: string
}): Promise<void> => {
  const alert = resolveCrossedLevel(debit)
  if (!alert) {
    return
  }
  const { ownerId, workspaceId } = debit
  // One job and one claim per channel: retrying a failed email never repeats
  // the push, and one channel's failure never stops the other.
  await Promise.all(
    aiCreditAlertChannels.map(async (channel) => {
      try {
        await enqueueAlert({ alert, channel, ownerId, workspaceId })
      } catch (err) {
        logger.warn(
          { err, ownerId, alert, channel },
          "ai-credit: failed to enqueue a credit alert",
        )
      }
    }),
  )
}

/**
 * Tells the wallet owner that a committed debit took their balance below the
 * low threshold, or to zero. Deliberately returns nothing to await and never
 * throws: the queue connection retries forever, so with Redis down
 * `queue.add` hangs, and neither that nor an error may reach the settlement.
 */
export const announceAiCreditDebit = (
  debit: Parameters<typeof enqueueCrossedLevel>[0],
): void => {
  enqueueCrossedLevel(debit).catch((err: unknown) => {
    logger.warn(
      { err, ownerId: debit.ownerId },
      "ai-credit: failed to evaluate a credit alert",
    )
  })
}
