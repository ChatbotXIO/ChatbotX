import { cacheConnections } from "@chatbotx.io/redis"
import {
  type AiAlertSubject,
  type AiCreditAlert,
  aiCreditAlertChannels,
  NotificationJobAction,
  type NotificationJobNotifyAiCredit,
  notificationQueue,
} from "@chatbotx.io/worker-config"
import { z } from "zod"
import { logger } from "../logger"
import { workspaceService } from "../workspace/service"

/** A balance that just dropped below this many credits ($0.50) is "low". */
export const LOW_AI_CREDIT_THRESHOLD = 500

const ALERT_CLAIM_TTL_SECONDS = 24 * 60 * 60
const MICRO_CREDITS_PER_CREDIT = 1_000_000n

/**
 * Retries for about an hour (30 s doubling, 8 attempts). No later debit crosses
 * the same level again, so a credit alert lost to a short SMTP or push outage
 * would never be sent.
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

/** Credit belongs to the owner; a key belongs to one workspace. */
const claimKey = (job: CreditAlertJob): string =>
  job.alert === "keyRejected"
    ? `ai-credit-alert:${job.alert}:${job.channel}:${job.workspaceId}:${job.keyId}`
    : `ai-credit-alert:${job.alert}:${job.channel}:${job.ownerId}`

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

/**
 * One job and one claim per channel: retrying a failed email never repeats the
 * push, and one channel's failure never stops the other.
 */
const enqueueOnEveryChannel = async (
  subject: AiAlertSubject,
): Promise<void> => {
  const { alert, ownerId, workspaceId } = subject
  await Promise.all(
    aiCreditAlertChannels.map(async (channel) => {
      try {
        await enqueueAlert({ ...subject, channel })
      } catch (err) {
        logger.warn(
          { err, ownerId, workspaceId, alert, channel },
          "ai-credit: failed to enqueue an alert",
        )
      }
    }),
  )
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
  await enqueueOnEveryChannel({ alert, ownerId, workspaceId })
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

/**
 * What a 400 or 429 names (`error.code`, `error.type`, a reason in its
 * `details`) when the key or its account is the problem. The spend codes are
 * `BILLING_CODES` of `packages/ai`, which decides retries there: that list is
 * in the client bundle and cannot import this module, nor this module it.
 */
const REJECTED_KEY_CODES = new Set([
  "API_KEY_INVALID", // Gemini, 400
  "api_key_spend_limit_exceeded",
  "billing_hard_limit_reached",
  "billing_not_active",
  "credit_balance_exhausted",
  "credit_balance_too_low",
  "enforced_spend_limit_reached", // Claude, 429 over the tier's monthly cap
  "insufficient_quota",
  "invalid_api_key",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "project_spend_limit_exceeded",
])

/**
 * The same, for providers that only say it in the message: Claude (400, no
 * credit or over a spend limit the owner set), Gemini (429, no prepaid credit
 * or over the spending cap) and xAI-style endpoints (400, wrong key). Gemini's
 * "exceeded your current quota" is left out: its per-minute rate limit says it
 * too. So is Claude's `rate_limit_error`, the type of any rate limit.
 */
const REJECTED_KEY_MESSAGE =
  /credit balance is too low|reached your specified (?:workspace )?api usage limits|prepayment credits are depleted|exceeded its monthly spending cap|(?:incorrect|invalid) api key/i

const optionalText = z.string().optional().catch(undefined)
const providerErrorFields = z.object({
  code: optionalText,
  details: z
    .union([
      z.array(z.object({ reason: optionalText })),
      z
        .object({ error_code: optionalText })
        .transform(({ error_code }) => [{ reason: error_code }]),
    ])
    .catch([]),
  message: optionalText,
  type: optionalText,
})
/** `{error: {...}}`, or xAI's `{code, error: "text"}`; Gemini may wrap either in a list. */
const providerErrorBody = z.preprocess(
  (body) => (Array.isArray(body) ? body[0] : body),
  z.union([
    z.object({ error: providerErrorFields }).transform(({ error }) => error),
    z
      .object({ code: optionalText, error: z.string() })
      .transform(({ code, error }) => ({
        code,
        details: [],
        message: error,
        type: undefined,
      })),
  ]),
)

const bodyNamesRejectedKey = (body: string): boolean => {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    return false
  }
  const parsed = providerErrorBody.safeParse(json)
  if (!parsed.success) {
    return false
  }
  const { code, details, message, type } = parsed.data
  return (
    [code, type, ...details.map(({ reason }) => reason)].some(
      (value) => value !== undefined && REJECTED_KEY_CODES.has(value),
    ) ||
    (message !== undefined && REJECTED_KEY_MESSAGE.test(message))
  )
}

const isOpenRouterUrl = (url: string): boolean =>
  URL.canParse(url) && new URL(url).hostname === "openrouter.ai"

/**
 * Whether a provider's HTTP answer means the key itself no longer works: wrong,
 * revoked, without access, or its account out of credit. Only the owner can fix
 * that, unlike a rate limit, an outage or a bad request. OpenRouter also answers
 * 403 for a prompt its moderation blocked, so its 403 does not count. The one
 * rule for every own key: AI models (`packages/ai`) and AI Router.
 */
export const isOwnKeyRejected = (answer: {
  body: string
  status: number
  /** Where the request went; an endpoint of any provider can be OpenRouter. */
  url: string
}): boolean => {
  const { body, status, url } = answer
  if (status === 403) {
    return !isOpenRouterUrl(url)
  }
  if (status === 400 || status === 429) {
    return bodyNamesRejectedKey(body)
  }
  return status === 401 || status === 402
}

type RejectedAiKey = {
  /** Tells the workspace's keys apart: the provider, or the connection's id. */
  keyId: string
  /** What the owner knows the key by: the provider's or the connection's name. */
  keyName: string
  workspaceId: string
}

const enqueueRejectedKey = async (key: RejectedAiKey): Promise<void> => {
  const { ownerId } = await workspaceService.findById({ id: key.workspaceId })
  await enqueueOnEveryChannel({ ...key, alert: "keyRejected", ownerId })
}

/**
 * Tells the workspace owner that a provider rejected the workspace's own AI
 * key, once per key in 24 hours. Like {@link announceAiCreditDebit}, nothing to
 * await and never throws: the AI answer must not wait for it.
 */
export const announceRejectedAiKey = (key: RejectedAiKey): void => {
  enqueueRejectedKey(key).catch((err: unknown) => {
    logger.warn(
      { err, keyId: key.keyId, workspaceId: key.workspaceId },
      "ai-credit: failed to raise a rejected key alert",
    )
  })
}
