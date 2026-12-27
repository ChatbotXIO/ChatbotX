import type {
  BreakdownFailureReason,
  GetBreakdownInput,
  GetBreakdownOutput,
} from "./schema"

/** The answer when nothing could be read: no rows, and `reason` says why (an empty list is never 'no audience'). */
export const unavailable = (
  input: GetBreakdownInput,
  reason: BreakdownFailureReason,
  retryAfterSeconds?: number,
): GetBreakdownOutput => ({
  network: input.network,
  dimension: input.dimension,
  currency: null,
  rows: [],
  coverage: {
    state: "unavailable",
    reason,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  },
})
