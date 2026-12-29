import { ChannelError, type ChannelErrorOptions } from "./channel-error"
import type { ChannelErrorCategory } from "./channel-error-codes"

/**
 * What the provider is known to have accepted when a multipart delivery failed.
 *
 * - `none`: the provider answered with a rejection of the very first call, so
 *   nothing was delivered. Safe to undo bookkeeping taken before the send.
 * - `partial`: at least one part was accepted before the failure.
 * - `unknown`: nothing proves either way (timeout, dropped connection, 5xx, an
 *   answer the integration cannot classify). The message may have gone out.
 */
export const DeliveryAcceptance = {
  none: "none",
  partial: "partial",
  unknown: "unknown",
} as const

export type DeliveryAcceptance =
  (typeof DeliveryAcceptance)[keyof typeof DeliveryAcceptance]

export type ChannelDeliveryErrorOptions = ChannelErrorOptions & {
  acceptance: DeliveryAcceptance
  /** Discrete provider calls accepted before the failure. */
  acceptedCount: number
}

/**
 * A {@link ChannelError} that also says how much of the delivery the provider
 * accepted. Thrown by the channel handlers that send a private reply (or the
 * first comment-anchored flow message) in several provider calls, so the worker
 * can undo what it recorded before the call only when nothing was accepted.
 */
export class ChannelDeliveryError extends ChannelError {
  readonly acceptance: DeliveryAcceptance
  readonly acceptedCount: number

  constructor(
    message: string,
    category: ChannelErrorCategory,
    options: ChannelDeliveryErrorOptions,
  ) {
    super(message, category, options)
    this.name = "ChannelDeliveryError"
    this.acceptance = options.acceptance
    this.acceptedCount = options.acceptedCount
  }

  /** Same error with the acceptance attached; keeps the origin error. */
  static fromChannelError(
    error: ChannelError,
    outcome: Pick<ChannelDeliveryErrorOptions, "acceptance" | "acceptedCount">,
  ): ChannelDeliveryError {
    return new ChannelDeliveryError(error.message, error.category, {
      code: error.code,
      httpStatusCode: error.httpStatusCode,
      subCode: error.subCode ?? null,
      type: error.type,
      reason: error.reason,
      ...outcome,
    })
      .setOriginError(error.getOriginError())
      .setRateUsage(error.rateUsage ?? null)
  }
}

/**
 * Wraps a mapped channel error with its delivery outcome while a handler
 * rethrows it. `providerRejected` is the integration's own verdict that the
 * provider answered the failed call with a rejection (see
 * `isGraphApiRejection`); only then, and only while no part was accepted,
 * is the outcome `none`. Anything accepted earlier is `partial`; every other
 * failure is `unknown`.
 */
export function toDeliveryError(
  error: ChannelError,
  props: { acceptedCount: number; providerRejected: boolean },
): ChannelDeliveryError {
  const { acceptedCount, providerRejected } = props
  if (error instanceof ChannelDeliveryError) {
    // A `none` raised before the loop cannot stand once a part was accepted.
    return error.acceptance === DeliveryAcceptance.none && acceptedCount > 0
      ? ChannelDeliveryError.fromChannelError(error, {
          acceptance: DeliveryAcceptance.partial,
          acceptedCount,
        })
      : error
  }
  let acceptance: DeliveryAcceptance = DeliveryAcceptance.unknown
  if (acceptedCount > 0) {
    acceptance = DeliveryAcceptance.partial
  } else if (providerRejected) {
    acceptance = DeliveryAcceptance.none
  }
  return ChannelDeliveryError.fromChannelError(error, {
    acceptance,
    acceptedCount,
  })
}

/**
 * A failure raised before any provider call was made (a missing id, a payload
 * the handler refuses to build): nothing was sent.
 */
export function rejectedBeforeSend(
  message: string,
  category: ChannelErrorCategory,
  options: ChannelErrorOptions = {},
): ChannelDeliveryError {
  return new ChannelDeliveryError(message, category, {
    ...options,
    acceptance: DeliveryAcceptance.none,
    acceptedCount: 0,
  })
}

/** The acceptance a thrown value carries; `unknown` for anything untyped. */
export function deliveryAcceptanceOf(error: unknown): DeliveryAcceptance {
  return error instanceof ChannelDeliveryError
    ? error.acceptance
    : DeliveryAcceptance.unknown
}
