import type { AdsStatusWriteRow } from "../ads-analytics/network-adapter"
import type { RefusedCode } from "./refusal"

/** A row whose switch was not read back: neither status is known. */
export const NOT_READ = {
  configuredStatus: null,
  effectiveStatus: null,
} as const

type Observed = { configuredStatus: string; effectiveStatus: null }

/** What a network that does not read the delivery status saw: its own switch only. */
export const observedOf = (status: string): Observed => ({
  configuredStatus: status,
  effectiveStatus: null,
})

/** A row nothing was changed for: refused before any write, or answered as refused. */
export const rejectedRow = (
  id: string,
  adAccountId: string | null,
  refusal: RefusedCode,
): AdsStatusWriteRow => ({
  id,
  outcome: "rejected",
  adAccountId,
  ...NOT_READ,
  code: refusal.code,
  ...(refusal.retryAfterSeconds === undefined
    ? {}
    : { retryAfterSeconds: refusal.retryAfterSeconds }),
  before: null,
})
