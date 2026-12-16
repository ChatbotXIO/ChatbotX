import { ORPCError } from "@orpc/client"

const CLIENT_ERROR_MIN = 400
const SERVER_ERROR_MIN = 500

/** The server refused the request (4xx): sending it again unchanged is refused again. */
export const isClientError = (
  error: unknown,
): error is ORPCError<string, unknown> =>
  error instanceof ORPCError &&
  error.status >= CLIENT_ERROR_MIN &&
  error.status < SERVER_ERROR_MIN

const REQUEST_IN_PROGRESS_CODE = "aiRequestInProgress"

/**
 * The server answered that this AI request failed. It replays that answer for
 * the same key, so pressing again needs a new key to really try again. An
 * answer that never arrived, or a request still running, keeps its key: the
 * result may already be paid for.
 */
export const isSettledFailure = (error: unknown): boolean =>
  error instanceof ORPCError && error.code !== REQUEST_IN_PROGRESS_CODE
