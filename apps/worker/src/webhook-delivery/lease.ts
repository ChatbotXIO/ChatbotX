import { env } from "../env"

/** The lease outlives the request by this much, so a slow endpoint cannot have its row taken mid-request. */
const LEASE_MARGIN_SECONDS = 10

/** The longest an attempt that already started can still run. */
export const DELIVERY_LEASE_SECONDS =
  Math.ceil(env.WEBHOOK_DELIVERY_TIMEOUT_MS / 1000) + LEASE_MARGIN_SECONDS
