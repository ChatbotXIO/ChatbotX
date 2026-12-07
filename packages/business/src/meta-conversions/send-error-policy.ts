import type { TransportFailure } from "@chatbotx.io/utils/transport-error"
import { logger } from "../logger"

/**
 * How a failed send is settled: rethrow for the job's retry (lease given back), hand the
 * lease back to pending with no retry left in the job (`release`: the sweep or redrive
 * sends it again), end the event failed, or end it as "Meta may have it".
 */
export type SendErrorResolution =
  | "retry"
  | "release"
  | "fail"
  | "outcomeUnknown"

/**
 * The one policy of every queued Meta send (Meta CAPI events and Auto send events):
 * - a request that got no HTTP answer after connecting may have reached Meta, which
 *   does not de-duplicate these events: it is never sent again (`outcomeUnknown`);
 * - a failure before any request was sent (DNS, refused, TLS), or an error Meta
 *   answered with a retryable status, is retried, unless this is the last attempt or
 *   the caller never retries (a manual send);
 * - an error of our own code (a database read, a token lookup) thrown before the request
 *   started cannot have reached Meta: it is retried like a failure before any request
 *   was sent, never recorded as a refusal by Meta. When no retry is left (the last
 *   attempt, or a manual send) it is handed back to pending (`release`), never ended
 *   failed; so is a failure before any request was sent on a queued send's last attempt;
 * - anything else is a refusal.
 */
export function resolveSendError(input: {
  error: unknown
  /** The request to Meta had been started when the error was thrown. */
  sendStarted: boolean
  finalAttempt: boolean
  /** False for a send delivered inside a user's request: nothing is retried. */
  allowRetry: boolean
  /** The client's own reading of the error (`classifySendFailure`). */
  classify: (error: unknown) => TransportFailure
}): SendErrorResolution {
  const transport = input.classify(input.error)
  if (input.sendStarted && transport === "unknown") {
    return "outcomeUnknown"
  }
  const failedBeforeRequest =
    transport === "notSent" || (transport === "local" && !input.sendStarted)
  if (!input.allowRetry || input.finalAttempt) {
    const ownErrorBeforeRequest = transport === "local" && !input.sendStarted
    const lastAttemptNotSent =
      transport === "notSent" && input.allowRetry && input.finalAttempt
    return ownErrorBeforeRequest || lastAttemptNotSent ? "release" : "fail"
  }
  const flaggedRetryable =
    input.error instanceof Error &&
    "retryable" in input.error &&
    input.error.retryable === true

  return failedBeforeRequest || flaggedRetryable ? "retry" : "fail"
}

const FENCED_WRITE_ATTEMPTS = 3
const FENCED_WRITE_BACKOFF_MS = 200

/**
 * Runs the write that records a send Meta already accepted. A transient database
 * error must not leave the lease to the sweep (which would call the event
 * `outcomeUnknown`), so it is tried a few times with a short backoff first; the last
 * error propagates and the sweep remains the safety net.
 */
export async function retryFencedWrite<T>(
  write: () => Promise<T>,
  backoffMs: number = FENCED_WRITE_BACKOFF_MS,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write()
    } catch (err) {
      if (attempt >= FENCED_WRITE_ATTEMPTS) {
        throw err
      }
      logger.warn(
        { err, attempt },
        "recording an accepted send failed; trying again",
      )
      await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt))
    }
  }
}

/**
 * What the stale-lease sweep does with ONE lease older than the stale window, for
 * every store that sends to Meta once (`MetaCapiEvent`, `AdsConversionEvent`). A
 * lease whose request never started cannot have reached Meta: it is given back and
 * queued again. One whose request had started may have, and Meta does not
 * de-duplicate these events, so it is never sent again: it ends as `outcomeUnknown`.
 * Both writes are fenced by the observed token, so a worker that finished or released
 * the lease in the meantime wins and the sweep changes nothing.
 */
export type StaleLeaseOutcome = "released" | "endedUnknown" | "skipped"

export async function settleStaleLease<TReleased>(lease: {
  /** Whether the request to Meta had started (the `sendStartedAt` stamp). */
  requestStarted: boolean
  /** Gives the unstarted lease back; null when it moved on. */
  releaseUnstarted: () => Promise<TReleased | null>
  requeue: (released: TReleased) => Promise<void>
  /** Ends the started lease as outcomeUnknown; falsy when it moved on. */
  endUnknown: () => Promise<unknown>
}): Promise<StaleLeaseOutcome> {
  if (!lease.requestStarted) {
    const released = await lease.releaseUnstarted()
    if (!released) {
      return "skipped"
    }
    await lease.requeue(released)

    return "released"
  }

  return (await lease.endUnknown()) ? "endedUnknown" : "skipped"
}
