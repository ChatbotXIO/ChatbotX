import type { AdsChangeItem } from "@chatbotx.io/business/ads-entity-management/schema"
import type {
  NetworkChange,
  NetworkCoverage,
} from "@chatbotx.io/business/ads-network-history/schema"

/** Networks whose own change history can be read (TikTok's is not supported yet). */
export const NETWORK_HISTORY_NETWORKS = ["meta", "google"] as const
export type NetworkHistoryNetworkName =
  (typeof NETWORK_HISTORY_NETWORKS)[number]

export const isNetworkHistoryNetwork = (
  network: string,
): network is NetworkHistoryNetworkName =>
  (NETWORK_HISTORY_NETWORKS as readonly string[]).includes(network)

/** The window the sheet asks for; Meta allows 7 days at most. */
export const HISTORY_DAYS = 7

export type HistoryEntry =
  | { source: "network"; at: number; event: NetworkChange }
  | { source: "ours"; at: number; change: AdsChangeItem }

/** Both lists as one, newest first; a tie keeps the network's own report first. */
export function mergeHistory(
  events: readonly NetworkChange[],
  changes: readonly AdsChangeItem[],
): HistoryEntry[] {
  const entries: HistoryEntry[] = [
    ...events.map(
      (event): HistoryEntry => ({
        source: "network",
        at: Date.parse(event.occurredAt),
        event,
      }),
    ),
    ...changes.map(
      (change): HistoryEntry => ({
        source: "ours",
        at: Date.parse(change.createdAt),
        change,
      }),
    ),
  ]
  return entries.sort((left, right) => right.at - left.at)
}

/**
 * The time before which a list that has more pages still to load is not
 * complete. An entry older than the NEWEST such time is held back until its
 * list loads further: showing it would hide, between two entries, older ones
 * of the other list that are not loaded yet.
 */
export function loadedFloorOf(
  lists: readonly { hasMore: boolean; times: readonly number[] }[],
): number | null {
  const floors = lists.flatMap((list) =>
    list.hasMore && list.times.length > 0 ? [Math.min(...list.times)] : [],
  )
  return floors.length === 0 ? null : Math.max(...floors)
}

export const withinLoadedWindow = (
  entries: readonly HistoryEntry[],
  floorMs: number | null,
): HistoryEntry[] =>
  floorMs === null
    ? [...entries]
    : entries.filter((entry) => entry.at >= floorMs)

/**
 * What the pages loaded so far say about the network's side: the LAST page
 * decides whether it is unavailable (a retry of that page replaces it; an
 * earlier unavailable page was retried), and a partial page is never hidden
 * by a later complete one.
 */
export function coverageOf(
  coverages: readonly NetworkCoverage[],
): NetworkCoverage | null {
  const last = coverages.at(-1)
  if (last?.state === "unavailable") {
    return last
  }
  return (
    coverages.find((coverage) => coverage.state === "partial") ?? last ?? null
  )
}

type NetworkKind = NetworkChange["kinds"][number]

/** The kinds of network event that belong to a history field filter, where a kind can establish the field. */
const KINDS_OF_FIELD: Readonly<Record<string, readonly NetworkKind[]>> = {
  status: ["status"],
  name: ["name"],
  budget: ["budget"],
  // No network kind says "spend cap", "start" or "end" apart from the rest of its group: those filters show none of the network's events.
  bidAmount: ["bid"],
}

/** Whether a network event answers a field filter (`all` shows every event). */
export const eventMatchesField = (
  event: Pick<NetworkChange, "kinds">,
  field: string,
): boolean =>
  field === "all" ||
  event.kinds.some((kind) => KINDS_OF_FIELD[field]?.includes(kind))

/**
 * The window of the network's side from the sheet's date filters: it ends at
 * the filter's end (else now) and reaches back at most `HISTORY_DAYS` (what
 * Meta allows; Google keeps 30), or to the filter's start when that is later.
 */
export function networkWindowOf(input: {
  fromIso: string | null
  toIso: string | null
  nowMs: number
}): { from: string; to: string } {
  // The server ends a window at now at the latest; the start is counted from that end.
  const to = Math.min(
    input.toIso ? Date.parse(input.toIso) : input.nowMs,
    input.nowMs,
  )
  const earliest = to - HISTORY_DAYS * 24 * 60 * 60 * 1000
  const from = input.fromIso
    ? Math.max(Date.parse(input.fromIso), earliest)
    : earliest
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() }
}
