/** Answers with a freshly generated signing secret: never stored for an idempotency replay. */
export const WEBHOOK_SIGNING_SECRET_ROTATE_PATH =
  "/v1/webhooks/{id}/signing-secret/rotate"
