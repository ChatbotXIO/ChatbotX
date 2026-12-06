import { metaConversionsErrors } from "@chatbotx.io/business/meta-conversions/error-table"
import type { ErrorMap } from "@orpc/server"
import {
  declareBusinessErrors,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSendingCapiTestEvent,
} from "@/lib/orpc/orpc-error-helper"

/** The destination of a request is not in the workspace: declared once for every route that takes a `destinationKey`. */
export const destinationNotFoundError = declareBusinessErrors(
  metaConversionsErrors,
  ["destinationNotFound"],
)

/** A test event (of a destination or of a rule): no customer to attribute it to, or a code Meta cannot take. */
export const possibleErrorsOnTestingConversionsDestination = {
  ...possibleErrorsOnSendingCapiTestEvent,
  ...declareBusinessErrors(metaConversionsErrors, [
    "sampleCustomerRequired",
    "contactNotFound",
    "contactNoConversation",
    "testEventCodeInvalid",
    "channelUnsupported",
  ]),
} satisfies ErrorMap

/** Pasting a dataset id and access token: Meta refuses the pair, the channel has no CAPI, or the attempt budget is spent. */
export const possibleErrorsOnConnectingCustomCapi = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(metaConversionsErrors, [
    "invalidToken",
    "channelUnsupported",
    "rateLimited",
  ]),
} satisfies ErrorMap
