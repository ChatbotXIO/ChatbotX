/**
 * The declared failures of the Conversions read service, as plain data. Its own
 * module with no imports beyond plain data so `apps/builder/src/lib/orpc/orpc-error-helper.ts`
 * (which the builder's oRPC router reaches, and so the Edge instrumentation
 * bundle) can take it through this narrow package subpath, like
 * `@chatbotx.io/business/errors`, instead of the `@chatbotx.io/business` barrel
 * or the service graph (AGENTS.md invariant 25). `errors.ts` re-exports it.
 */
import { metaConversionsErrors } from "../meta-conversions/error-table"

/** `message` says how to fix it. */
export const conversionsErrors = {
  invalidCursor: {
    code: "invalidCursor",
    status: 400,
    message: "This page cursor is not valid. Start again without a cursor.",
  },
  cursorFilterMismatch: {
    code: "cursorFilterMismatch",
    status: 422,
    message:
      "This cursor belongs to a different set of filters. Use the same filters as the request that returned it, or start again without a cursor.",
  },
  invalidRange: {
    code: "invalidRange",
    status: 422,
    message:
      "The date range is not valid: it must end after it starts and span at most 13 months.",
  },
  rangeTooOld: {
    code: "rangeTooOld",
    status: 400,
    message:
      "The date range starts more than 13 months ago. Conversion events are kept for 13 months: use a later start date.",
  },
  invalidInboxIds: {
    code: "invalidInboxIds",
    status: 400,
    message:
      "inboxIds must be inboxes of this workspace on one ads channel (WhatsApp, Messenger or Instagram), all of the same channel and of conversationChannel when it is given. List the ids with inboxes.list.",
  },
  invalidEventId: {
    code: "invalidEventId",
    status: 422,
    message:
      "This event id is not valid. Use an id returned by the events list.",
  },
  searchTooBroad: {
    code: "searchTooBroad",
    status: 422,
    message:
      "This search matches too many customers. Type more of the name, email or phone number.",
  },
  searchTooShort: {
    code: "searchTooShort",
    status: 422,
    message:
      "Type at least 3 characters of the customer's name, email or phone number, or a whole order number.",
  },
  eventNotFound: {
    code: "eventNotFound",
    status: 404,
    message: "This event was not found in the workspace.",
  },
  destinationNotFound: metaConversionsErrors.destinationNotFound,
} as const
