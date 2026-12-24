import { DeclaredRequestError } from "../declared-error"
import { webhookErrors } from "./error-table"

export * from "./error-table"

export type WebhookErrorKey = keyof typeof webhookErrors

export class WebhookRequestError extends DeclaredRequestError<WebhookErrorKey> {
  constructor(key: WebhookErrorKey, message?: string) {
    super(webhookErrors, key, message)
  }
}

/** A rotation refused because the previous signing secret is still valid; `rotatableAt` is when it can be rotated again. */
export class SigningSecretGraceActiveError extends WebhookRequestError {
  readonly rotatableAt: Date

  constructor(rotatableAt: Date) {
    super(
      "signingSecretGraceActive",
      `The previous signing secret is still valid until ${rotatableAt.toISOString()}, so the secret cannot be rotated again before then.`,
    )
    this.rotatableAt = rotatableAt
  }
}
