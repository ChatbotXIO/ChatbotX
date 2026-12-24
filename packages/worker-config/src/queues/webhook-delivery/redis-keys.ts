/**
 * The Redis keys of outbound webhook delivery state, in one place: the worker
 * writes them (breaker, busy marker, in-flight permits, sweep cursor) and the
 * business layer clears the breaker's when a user resumes a webhook by hand.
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

/** A webhook's in-flight permits (a sorted set of holders scored by expiry). */
export const webhookInFlightKey = (webhookId: string) =>
  `webhook-delivery:in-flight:${webhookId}`

/** Where the sweeper's last scan of due rows stopped. */
export const WEBHOOK_SWEEP_CURSOR_KEY = "webhook-delivery:sweep-cursor"
