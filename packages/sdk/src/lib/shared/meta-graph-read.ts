import {
  classifyGraphReadError,
  GraphReadErrorKind,
} from "@chatbotx.io/utils/meta-graph-errors"
import { ChannelError } from "../channel-error"
import { ChannelErrorCategory } from "../channel-error-codes"

const CATEGORY_BY_READ_KIND: Readonly<
  Record<GraphReadErrorKind, ChannelErrorCategory>
> = {
  [GraphReadErrorKind.authFailed]: ChannelErrorCategory.AUTH_FAILED,
  [GraphReadErrorKind.rateLimited]: ChannelErrorCategory.RATE_LIMITED,
  [GraphReadErrorKind.permissionDenied]: ChannelErrorCategory.PERMISSION_DENIED,
  [GraphReadErrorKind.transient]: ChannelErrorCategory.NETWORK_ERROR,
  // A deleted post and a lost permission are the same Graph answer.
  [GraphReadErrorKind.objectUnreadable]: ChannelErrorCategory.UNKNOWN,
  [GraphReadErrorKind.payloadInvalid]: ChannelErrorCategory.PAYLOAD_INVALID,
  [GraphReadErrorKind.unknown]: ChannelErrorCategory.UNKNOWN,
}

const toNumber = (value: string | number | null | undefined) => {
  if (value === null || value === undefined) {
    return
  }
  const parsed = Number(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

/**
 * The same error under another category. Keeps the message, codes, `type`,
 * reason and the original cause, so logs still carry the platform's payload.
 */
const withChannelErrorCategory = (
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

const mapMetaGraphReadError = (
  raw: unknown,
  mapToChannelError: (error: unknown) => ChannelError,
): ChannelError => {
  if (raw instanceof ChannelError) {
    return raw.category === ChannelErrorCategory.NOT_FOUND
      ? withChannelErrorCategory(raw, ChannelErrorCategory.UNKNOWN)
      : raw
  }
  const mapped = mapToChannelError(raw)
  const kind = classifyGraphReadError({
    code: toNumber(mapped.code),
    httpStatus: mapped.httpStatusCode,
    subCode: toNumber(mapped.subCode),
  })
  return withChannelErrorCategory(mapped, CATEGORY_BY_READ_KIND[kind], raw)
}

/**
 * Runs a Meta Graph READ (post listing or single post) for the sync and
 * rethrows any failure as a `ChannelError`. `mapToChannelError` is the
 * integration's own mapper, used only to extract the code, sub-code, status and
 * type; the category is then decided by the shared read rules
 * (`classifyGraphReadError`), not by the integration's send-tuned mapper, so a
 * transient answer stays retryable and "does not exist" never reads as a
 * permanent rejection or as a deleted post. A `ChannelError` thrown by the read
 * itself passes through (a `NOT_FOUND` is downgraded to `UNKNOWN`).
 */
export const withMetaGraphReadErrors = async <T>(
  read: () => Promise<T>,
  mapToChannelError: (error: unknown) => ChannelError,
): Promise<T> => {
  try {
    return await read()
  } catch (error) {
    throw mapMetaGraphReadError(error, mapToChannelError)
  }
}
