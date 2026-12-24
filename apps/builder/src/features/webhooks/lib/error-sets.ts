import { webhookErrors } from "@chatbotx.io/business/webhook/error-table"
import type { ErrorMap } from "@orpc/server"
import {
  declareBusinessErrors,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"

/** A resend is refused while the first copy still works, or when the webhook cannot receive it. */
export const possibleErrorsOnResendingDelivery = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(webhookErrors, [
    "deliveryInProgress",
    "webhookUnavailable",
    "deliveryAlreadyQueued",
  ]),
} satisfies ErrorMap

/** Two rotations at once: one wins, the other gets the conflict. A rotation inside the previous secret's grace window is refused. */
export const possibleErrorsOnRotatingSigningSecret = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(webhookErrors, [
    "signingSecretConflict",
    "signingSecretGraceActive",
  ]),
} satisfies ErrorMap
