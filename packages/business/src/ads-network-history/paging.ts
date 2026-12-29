import type { NetworkChange } from "./schema"

/**
 * Pages of what a network reports, cut only between whole seconds (Meta stamps
 * to the second, Google to the microsecond): a page never splits a second, so
 * the next page's window (`before`, exclusive) never repeats or skips an event.
 *
 * A source read is a bounded list. When it hit its bound (`floorMs` is the
 * oldest time it read), the events of the floor's own second may be an
 * incomplete group and are held back: the next page asks again from that
 * second. A single second that alone holds a whole read (`isFloorSaturated`,
 * judged on the rows before any filter) cannot be traversed: it is skipped and
 * the page says `partial`.
 */
const secondOf = (ms: number): number => Math.floor(ms / 1000)

export type EventPage = {
  page: NetworkChange[]
  /** Exclusive upper bound of the next page's window; null when this was the last page. */
  nextBeforeMs: number | null
  /** A second too dense to read was skipped. */
  partial: boolean
}

const byTimeDescending = (left: NetworkChange, right: NetworkChange): number =>
  Date.parse(right.occurredAt) - Date.parse(left.occurredAt) ||
  left.eventKey.localeCompare(right.eventKey)

export const sortedNewestFirst = (
  events: readonly NetworkChange[],
): NetworkChange[] => [...events].sort(byTimeDescending)

export function pageEvents(input: {
  events: readonly NetworkChange[]
  floorMs: number | null
  /** The whole read sits in the floor's second (see `NetworkRead`): only then can nothing be asked again. */
  isFloorSaturated: boolean
  limit: number
}): EventPage {
  const sorted = sortedNewestFirst(input.events)
  const floorSecond = input.floorMs === null ? null : secondOf(input.floorMs)
  const eligible =
    floorSecond === null
      ? sorted
      : sorted.filter(
          (event) => secondOf(Date.parse(event.occurredAt)) > floorSecond,
        )
  const afterEligible = (): EventPage => {
    if (floorSecond === null) {
      return { page: eligible, nextBeforeMs: null, partial: false }
    }
    // Nothing eligible but rows of other seconds were read (they did not match a filter): asking again from the floor's
    // second moves the window back. Only a second that fills the whole read cannot be crossed: it is skipped.
    if (eligible.length === 0 && input.isFloorSaturated) {
      return { page: [], nextBeforeMs: floorSecond * 1000, partial: true }
    }
    return {
      page: eligible,
      nextBeforeMs: (floorSecond + 1) * 1000,
      partial: false,
    }
  }
  if (eligible.length <= input.limit) {
    return afterEligible()
  }
  const lastSecond = secondOf(
    Date.parse(eligible[input.limit - 1]?.occurredAt ?? ""),
  )
  let end = input.limit
  while (
    end < eligible.length &&
    secondOf(Date.parse(eligible[end]?.occurredAt ?? "")) === lastSecond
  ) {
    end += 1
  }
  if (end === eligible.length) {
    return afterEligible()
  }
  return {
    page: eligible.slice(0, end),
    nextBeforeMs: lastSecond * 1000,
    partial: false,
  }
}
