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
