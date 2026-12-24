/**
 * The Redis keys of outbound webhook delivery state, in one place: the worker
 * writes them (breaker, busy marker) and the business layer clears them when a
 * user resumes a webhook by hand.
 */
export const webhookBreakerKeys = (webhookId: string) => ({
  /** Failures counted towards the pause threshold. */
  failures: `webhook-breaker:failures:${webhookId}`,
  /** Present while half-open after a pause; its value is where the drain continues. */
  probe: `webhook-breaker:probe:${webhookId}`,
  /** Present for the length of a pause the breaker just started. */
  tripped: `webhook-breaker:tripped:${webhookId}`,
})

/** Marks a webhook whose in-flight cap turned wake-ups away. */
export const webhookBusyKey = (webhookId: string) =>
  `webhook-delivery:busy:${webhookId}`

/** Short lock on a row already woken for a busy webhook. */
export const webhookWokenKey = (rowId: string) =>
  `webhook-delivery:busy-woken:${rowId}`
