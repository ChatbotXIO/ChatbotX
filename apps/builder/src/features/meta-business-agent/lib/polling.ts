import { useRef } from "react"

type PollBound = {
  intervalMs: number
  /** After this long the UI stops polling and offers "Check again". */
  maxMs: number
}

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS

/** What is polled, how often and for how long. The server never polls. */
export const POLL_BOUNDS = {
  websiteCrawl: { intervalMs: 5 * SECOND_MS, maxMs: 2 * MINUTE_MS },
  fileUpload: { intervalMs: 3 * SECOND_MS, maxMs: 15 * MINUTE_MS },
  mcpSync: { intervalMs: 5 * SECOND_MS, maxMs: MINUTE_MS },
  /** Meta takes a moment to prepare a new agent. */
  agentSetup: { intervalMs: 4 * SECOND_MS, maxMs: 90 * SECOND_MS },
  /** A store connection changes in the worker. */
  storeConnection: { intervalMs: 4 * SECOND_MS, maxMs: 90 * SECOND_MS },
} as const satisfies Record<string, PollBound>

type PollQuery<TData> = { state: { data?: TData } }

/**
 * A TanStack `refetchInterval` that polls while `isBusy(data)` holds and gives
 * up once `bound.maxMs` has passed since the work was first seen busy.
 * `isExhausted()` tells the render it gave up (show "Check again");
 * `restart()` starts a new bounded window (call it before refetching).
 */
export const useBoundedRefetchInterval = <TData>(
  bound: PollBound,
  isBusy: (data: TData | undefined) => boolean,
) => {
  const busySince = useRef<number | null>(null)

  const refetchInterval = (query: PollQuery<TData>): number | false => {
    if (!isBusy(query.state.data)) {
      busySince.current = null
      return false
    }
    busySince.current ??= Date.now()
    return Date.now() - busySince.current < bound.maxMs
      ? bound.intervalMs
      : false
  }

  return {
    refetchInterval,
    // The last poll lands up to one interval before `maxMs`, so count that
    // as already exhausted: no further fetch comes to re-render the button.
    isExhausted: (): boolean =>
      busySince.current !== null &&
      Date.now() - busySince.current >= bound.maxMs - bound.intervalMs,
    restart: () => {
      busySince.current = null
    },
  }
}
