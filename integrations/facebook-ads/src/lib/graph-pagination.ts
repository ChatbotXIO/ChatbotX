import { ADS_PAGE_LIMIT, MAX_GRAPH_PAGES } from "../constants"
import { GraphReadStoppedError } from "../exception"
import { facebookAdsLogger } from "../logger"
import { facebookAdsGraphClient, type GraphAttemptControl } from "./http-client"

type GraphPage<T> = {
  data?: T[]
  paging?: { cursors?: { after?: string }; next?: string }
}

export type BoundedPages<T> = { data: T[]; truncated: boolean }

export type GraphPagesBounds = {
  /** Stop after more than this many rows exist; `data` is cut to this length. */
  maxRows?: number
  /**
   * The caller's throttle gate, asked before every page request; true throws
   * `GraphReadStoppedError` and discards what was read. A read with a gate does
   * not retry a 429 here: the gate decides when to ask Meta again.
   */
  shouldStop?: () => Promise<boolean>
  /** Bulk sync: announce and, if wanted, forbid the client's own retries per physical attempt. */
  attempts?: GraphAttemptControl
}

/**
 * Follows `paging.cursors.after` (`paging.next` is an absolute URL while the ky
 * client is baseUrl-relative). Stops at `MAX_GRAPH_PAGES` pages, or - when
 * `maxRows` is set - as soon as `maxRows + 1` rows have arrived (the extra row
 * proves there is more). Either way `truncated` is true and a warning is logged.
 */
export async function fetchGraphPages<T>(
  endpoint: string,
  searchParams: Record<string, string>,
  { maxRows, shouldStop, attempts }: GraphPagesBounds = {},
): Promise<BoundedPages<T>> {
  // Reporting bounds exceed the legacy page cap, so the cap grows to hold `maxRows + 1` rows.
  const maxPages =
    maxRows === undefined
      ? MAX_GRAPH_PAGES
      : Math.max(MAX_GRAPH_PAGES, Math.ceil((maxRows + 1) / ADS_PAGE_LIMIT))
  const results: T[] = []
  let after: string | undefined
  let truncated = false
  for (let page = 0; page < maxPages; page++) {
    if (await shouldStop?.()) {
      throw new GraphReadStoppedError()
    }
    const res = await facebookAdsGraphClient.get<GraphPage<T>>(endpoint, {
      searchParams: after ? { ...searchParams, after } : searchParams,
      retryRateLimited: shouldStop === undefined,
      ...(attempts ? { attempts } : {}),
    })
    results.push(...(res.data ?? []))
    after = res.paging?.next ? res.paging.cursors?.after : undefined
    if (maxRows !== undefined && results.length > maxRows) {
      truncated = true
      break
    }
    if (!after) {
      break
    }
    truncated = page === maxPages - 1
  }
  if (truncated) {
    facebookAdsLogger.warn(
      { endpoint, maxPages, maxRows },
      "Facebook Ads Graph pagination truncated: more rows exist beyond the page or row bound",
    )
  }
  return {
    data: maxRows === undefined ? results : results.slice(0, maxRows),
    truncated,
  }
}

/** Legacy array-shaped reader: every page up to `MAX_GRAPH_PAGES`. */
export async function fetchAllPages<T>(
  endpoint: string,
  searchParams: Record<string, string>,
  bounds: Pick<GraphPagesBounds, "shouldStop"> = {},
): Promise<T[]> {
  return (await fetchGraphPages<T>(endpoint, searchParams, bounds)).data
}
