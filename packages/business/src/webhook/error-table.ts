/**
 * The declared failures of the outbound webhook services, as plain data. Its
 * own module with no imports so the builder's oRPC error helper can take it
 * through the narrow `@chatbotx.io/business/webhook/error-table` subpath
 * instead of the service graph (AGENTS.md invariant 25). `errors.ts`
 * re-exports it. `message` says how to fix it.
 */
export const webhookErrors = {
  invalidCursor: {
    code: "invalidCursor",
    status: 400,
    message: "This page cursor is not valid. Start again without a cursor.",
  },
  deliveryInProgress: {
    code: "webhookDeliveryInProgress",
    status: 409,
    message:
      "This delivery is still being sent. Wait for it to finish or fail, then resend it.",
  },
  webhookUnavailable: {
    code: "webhookUnavailable",
    status: 409,
    message:
      "The webhook is turned off, disabled or deleted. Turn it on or resume it, then resend.",
  },
  deliveryAlreadyQueued: {
    code: "webhookDeliveryAlreadyQueued",
    status: 409,
    message:
      "A copy of this event is already queued for this webhook. Wait for it to be delivered.",
  },
  signingSecretGraceActive: {
    code: "webhookSigningSecretGraceActive",
    status: 409,
    message:
      "The previous signing secret is still valid, so the secret cannot be rotated again yet. Wait until it expires, then rotate.",
  },
  signingSecretConflict: {
    code: "webhookSigningSecretConflict",
    status: 409,
    message:
      "The signing secret was changed at the same time by someone else. Reload and try again.",
  },
} as const
