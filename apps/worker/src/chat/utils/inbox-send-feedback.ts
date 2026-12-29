import { type InboxSendSignal, recordFeedback } from "@chatbotx.io/business"
import {
  ChannelError,
  isRateLimited,
  type OutgoingSendResult,
} from "@chatbotx.io/sdk"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { logger } from "../../lib/logger"

/** The inbox a send goes to, as its contact inbox row names it. */
export type InboxSendTarget = {
  inboxId: string
  channel: string
}

const signalOfResult = (result: OutgoingSendResult): InboxSendSignal => ({
  rateLimited: false,
  usagePercent: result.rateUsage?.usagePercent ?? null,
  regainAfterMs: result.rateUsage?.regainAfterMs ?? null,
})

/** A provider rejection says something about the budget; any other failure says nothing. */
const signalOfError = (error: unknown): InboxSendSignal | null =>
  error instanceof ChannelError
    ? {
        rateLimited: isRateLimited(error),
        usagePercent: error.rateUsage?.usagePercent ?? null,
        regainAfterMs: error.rateUsage?.regainAfterMs ?? null,
      }
    : null

/**
 * Feeds what a send learned about the inbox's budget to the pacing state (which
 * ignores a reading that says nothing and throttles good ones). It is
 * fire-and-forget: it never delays or changes the send, and a Redis failure is
 * only logged.
 */
const reportSignal = (target: InboxSendTarget, signal: InboxSendSignal) => {
  const channel = channelTypes.safeParse(target.channel)
  if (!channel.success) {
    return
  }
  Promise.resolve()
    .then(() =>
      recordFeedback({
        inboxId: target.inboxId,
        channel: channel.data,
        signal,
      }),
    )
    .catch((error: unknown) => {
      logger.warn(
        { err: error, inboxId: target.inboxId },
        "Could not record the inbox send feedback",
      )
    })
}

/**
 * Runs one provider send and reports its budget reading (from the result, or
 * from the error that rejected it) to the inbox's adaptive cap. The result or
 * the error is passed through untouched. Applies to every send that goes through
 * the two send chokepoints, live traffic included: this only gives feedback,
 * it never gates.
 */
export const withInboxSendFeedback = async <TResult extends OutgoingSendResult>(
  target: InboxSendTarget,
  send: () => Promise<TResult>,
): Promise<TResult> => {
  let result: TResult
  try {
    result = await send()
  } catch (error) {
    const signal = signalOfError(error)
    if (signal) {
      reportSignal(target, signal)
    }
    throw error
  }
  reportSignal(target, signalOfResult(result))
  return result
}
