import { errorCauseCode } from "@chatbotx.io/business/net/pinned-fetch"
import type { WebhookDeliverySettlement } from "@chatbotx.io/database/repositories"

/** Longest a retry may be pushed back, whatever `Retry-After` asks. */
const MAX_RETRY_DELAY_SECONDS = 60 * 60

export type DeliveryOutcome =
  /** Stop and mark failed; 410 additionally disables the webhook. */
  | { kind: "failed"; error: string; status: number | null; isGone?: boolean }
  | {
      kind: "retry"
      error: string
      retryAfterSeconds: number | null
      status: number | null
    }
  | { kind: "succeeded"; status: number }

/**
 * How an HTTP answer is read. 3xx is a failure because redirects are never
 * followed (a redirect target is not SSRF-checked); any other status (the rest
 * of 4xx, and anything unusual) is the receiver's final word.
 */
export const classifyResponse = (
  status: number,
  retryAfterSeconds: number | null,
): DeliveryOutcome => {
  if (status >= 200 && status < 300) {
    return { kind: "succeeded", status }
  }
  if (status === 410) {
    return {
      kind: "failed",
      status,
      error: "The endpoint answered 410 Gone",
      isGone: true,
    }
  }
  if (status === 408 || status === 429 || status >= 500) {
    return {
      kind: "retry",
      status,
      retryAfterSeconds,
      error: `The endpoint answered ${status}`,
    }
  }
  if (status >= 300 && status < 400) {
    return {
      kind: "failed",
      status,
      error: `The endpoint answered ${status}; redirects are not followed`,
    }
  }
  return { kind: "failed", status, error: `The endpoint answered ${status}` }
}

/** A request that never got an answer is always worth another try. */
export const classifyTransportError = (error: unknown): DeliveryOutcome => ({
  kind: "retry",
  status: null,
  retryAfterSeconds: null,
  error: describeTransportError(error),
})

const describeTransportError = (error: unknown): string => {
  if (error instanceof Error && error.name === "TimeoutError") {
    return "The endpoint did not answer in time"
  }
  const code = errorCauseCode(error)
  return code === undefined
    ? "Could not reach the endpoint"
    : `Could not reach the endpoint (${code})`
}

/**
 * The row's next state after an outcome that is not a success. A retry spends
 * the next scheduled delay, or `Retry-After` when that is longer (capped at 1h);
 * once `retryDelaysSeconds` is used up it fails.
 */
export const toFailureSettlement = (input: {
  attemptCount: number
  now: Date
  outcome: Exclude<DeliveryOutcome, { kind: "succeeded" }>
  retryDelaysSeconds: readonly number[]
}): WebhookDeliverySettlement => {
  const { outcome } = input
  const scheduledDelay = input.retryDelaysSeconds[input.attemptCount - 1]
  if (outcome.kind === "failed" || scheduledDelay === undefined) {
    return {
      outcome: "failed",
      lastResponseStatus: outcome.status,
      lastError: outcome.error,
    }
  }
  const delaySeconds = Math.min(
    Math.max(outcome.retryAfterSeconds ?? 0, scheduledDelay),
    MAX_RETRY_DELAY_SECONDS,
  )
  return {
    outcome: "retry",
    nextAttemptAt: new Date(input.now.getTime() + delaySeconds * 1000),
    lastResponseStatus: outcome.status,
    lastError: outcome.error,
  }
}
