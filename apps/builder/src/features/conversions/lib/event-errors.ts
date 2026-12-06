import { conversionsErrors } from "@chatbotx.io/business/conversions/error-table"
import { ORPCError } from "@orpc/client"

const isConversionsError =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof ORPCError && error.code === code

/** The id is well formed but names no event of this workspace (a stale or foreign link). */
export const isEventNotFound = isConversionsError(
  conversionsErrors.eventNotFound.code,
)

/** A search the server refuses to run: it names too many customers, or is too short to name any. */
export const isSearchRefused = (error: unknown): boolean =>
  isConversionsError(conversionsErrors.searchTooBroad.code)(error) ||
  isConversionsError(conversionsErrors.searchTooShort.code)(error)

const NOT_FOUND_STATUS = 404

/** The customer (or their conversation) is not there, or outside the member's contact scope: the same 404. */
export const isCustomerNotFound = (error: unknown): boolean =>
  error instanceof ORPCError && error.status === NOT_FOUND_STATUS

/** The destination key is well formed but names nothing in this workspace (a stale or foreign link). */
export const isDestinationNotFound = isConversionsError(
  conversionsErrors.destinationNotFound.code,
)
