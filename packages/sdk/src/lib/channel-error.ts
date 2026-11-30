import {
  type ChannelErrorCategory,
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
 * Runs a channel read and rethrows any failure through `mapError`, so the
 * caller always sees a `ChannelError` (and never a channel's raw exception).
 */
export const withChannelErrors = async <T>(
  read: () => Promise<T>,
  mapError: (error: unknown) => ChannelError,
): Promise<T> => {
  try {
    return await read()
  } catch (error) {
    throw mapError(error)
  }
}

/**
 * The same error under another category. Keeps the message, codes, `type`,
 * reason and the original cause, so logs still carry the platform's payload.
 */
export const withChannelErrorCategory = (
  error: ChannelError,
  category: ChannelErrorCategory,
  cause: unknown = error.getOriginError(),
): ChannelError =>
  new ChannelError(error.message, category, {
    code: error.code,
    httpStatusCode: error.httpStatusCode,
    reason: error.reason,
    subCode: error.subCode,
    type: error.type,
  }).setOriginError(cause)
