import type { RateUsage } from "@chatbotx.io/utils/meta-usage"
import {
  ChannelErrorCategory,
  type ChannelErrorReason,
  PERMANENT_CATEGORIES,
  RETRYABLE_CATEGORIES,
} from "./channel-error-codes"
import { SdkException, UNKNOWN_ERROR } from "./exception"
import type { ParsedError } from "./schemas"

export type ChannelErrorOptions = {
  code?: string | number
  httpStatusCode?: number
  subCode?: string | number | null
  type?: string
  reason?: ChannelErrorReason
}

export class ChannelError extends SdkException {
  readonly category: ChannelErrorCategory
  readonly isRetryable: boolean
  readonly isPermanent: boolean
  readonly reason?: ChannelErrorReason
  /**
   * What the failed call told us about the account's budget (from the
   * response headers), when the integration read one. Set by the integration
   * that made the call; absent for every other failure.
   */
  #rateUsage?: RateUsage

  constructor(
    message: string,
    category: ChannelErrorCategory,
    options: ChannelErrorOptions = {},
  ) {
    const {
      code = UNKNOWN_ERROR.code,
      httpStatusCode = 400,
      subCode = null,
      type,
      reason,
    } = options

    super(message, "channelError", httpStatusCode, null, type)
    this.code = code
    this.subCode = subCode
    this.category = category
    this.isRetryable = RETRYABLE_CATEGORIES.has(category)
    this.isPermanent = PERMANENT_CATEGORIES.has(category)
    this.reason = reason
  }

  get rateUsage(): RateUsage | undefined {
    return this.#rateUsage
  }

  /** Attaches the reading of the failed call; `null` leaves the error unchanged. */
  setRateUsage(rateUsage: RateUsage | null): this {
    if (rateUsage) {
      this.#rateUsage = rateUsage
    }
    return this
  }

  override async getErrorData(): Promise<ParsedError> {
    return { ...(await super.getErrorData()), reason: this.reason }
  }
}

/**
 * A `take` the channel refused because this app is not allowed to take the
 * thread (WhatsApp: only the escalation partner may take, Meta error
 * `2494191`). Channel-agnostic: the channel's handler decides which of its
 * errors this is; callers only branch on the class. Keeps the original
 * category, codes and type.
 */
export class ThreadControlTakeRefusedError extends ChannelError {
  static fromChannelError(error: ChannelError): ThreadControlTakeRefusedError {
    return new ThreadControlTakeRefusedError(error.message, error.category, {
      code: error.code,
      httpStatusCode: error.httpStatusCode,
      subCode: error.subCode ?? null,
      type: error.type,
      reason: error.reason,
    }).setOriginError(error.getOriginError())
  }
}

/**
 * A send to a voice contact whose call is no longer live (the caller hung up,
 * or the provider reports the call is not in progress). Not a failed send:
 * the message has nowhere to go, so it is never retried.
 */
export class VoiceCallEndedError extends ChannelError {
  constructor(message = "The voice call has ended") {
    super(message, ChannelErrorCategory.NOT_FOUND, {
      code: "voice_call_ended",
      httpStatusCode: 410,
    })
    this.name = "VoiceCallEndedError"
  }
}

export const isVoiceCallEndedError = (e: unknown): e is VoiceCallEndedError =>
  e instanceof VoiceCallEndedError

/**
 * A send to an SMS contact who has not opted in (`Contact.smsOptIn` is false).
 * Never retried: the consent has to change first.
 */
export class SmsNotOptedInError extends ChannelError {
  constructor(message = "Contact has not opted in to SMS") {
    super(message, ChannelErrorCategory.UNKNOWN, {
      code: "SMS_OPT_IN_REQUIRED",
      httpStatusCode: 422,
    })
    this.name = "SmsNotOptedInError"
  }
}

export const isSmsNotOptedInError = (e: unknown): e is SmsNotOptedInError =>
  e instanceof SmsNotOptedInError
