import type {
  AdInsightProvenance,
  InsightProvenance,
} from "../ad-performance-report-schema"

/** Where one ad account's numbers of a report came from. */
export type PartProvenance = {
  delivery: "stored" | "live"
  /** Epoch ms the stored numbers were read (stored only). */
  dataAsOf: number | null
  isDelayed: boolean
  /** `live`: the range's reach was read; `unavailable`: that read failed (the stored numbers stand). */
  reach: "live" | "unavailable"
}

export const LIVE_PROVENANCE: PartProvenance = {
  delivery: "live",
  dataAsOf: null,
  isDelayed: false,
  reach: "live",
}

/** What share of the parts the store answered: all of them, some, or none. */
function storedShareOf(isAll: boolean, isAny: boolean) {
  if (isAll) {
    return { coverage: "complete", source: "stored" } as const
  }
  return isAny
    ? ({ coverage: "partial", source: "mixed" } as const)
    : ({ coverage: "none", source: "live" } as const)
}

/** What every part of a report said, as the answer shows it: `complete` when all parts were stored, `partial` when some were. */
export function provenanceOfParts(
  parts: readonly PartProvenance[],
): AdInsightProvenance {
  const stored = parts.filter((part) => part.delivery === "stored")
  const dataAsOfs = stored.flatMap((part) =>
    part.dataAsOf === null ? [] : [part.dataAsOf],
  )
  // A late part with no read time is unknown freshness: no account's time may stand for the report.
  const isTimeUnknown = stored.some(
    (part) => part.isDelayed && part.dataAsOf === null,
  )
  const share = storedShareOf(
    parts.length > 0 && stored.length === parts.length,
    stored.length > 0,
  )
  return {
    coverage: share.coverage,
    delivery: {
      source: share.source,
      dataAsOf:
        dataAsOfs.length > 0 && !isTimeUnknown ? Math.min(...dataAsOfs) : null,
    },
    isDelayed: stored.some((part) => part.isDelayed),
    reach: {
      source: parts.some((part) => part.reach === "unavailable")
        ? "unavailable"
        : "live",
    },
  }
}

/** The ad report's provenance without the reach group (the chart has none). */
export const withoutReach = ({
  reach: _reach,
  ...provenance
}: AdInsightProvenance): InsightProvenance => provenance

/** The provenance of several reports' worth of parts (one per currency group of an all-accounts read), as one. */
export function mergeProvenance(
  items: readonly AdInsightProvenance[],
): AdInsightProvenance {
  const share = storedShareOf(
    items.length > 0 && items.every((item) => item.coverage === "complete"),
    items.some((item) => item.coverage !== "none"),
  )
  const dataAsOfs = items.flatMap((item) => item.delivery.dataAsOf ?? [])
  const isTimeUnknown = items.some(
    (item) =>
      item.isDelayed &&
      item.coverage !== "none" &&
      item.delivery.dataAsOf === null,
  )
  return {
    coverage: share.coverage,
    delivery: {
      source: share.source,
      dataAsOf:
        dataAsOfs.length > 0 && !isTimeUnknown ? Math.min(...dataAsOfs) : null,
    },
    isDelayed: items.some((item) => item.isDelayed),
    reach: {
      source: items.some((item) => item.reach.source === "unavailable")
        ? "unavailable"
        : "live",
    },
  }
}

/** What an answer says when every number was read from the network (campaign and ad set rows are the network's own level numbers). */
export const LIVE_ANSWER_PROVENANCE: AdInsightProvenance = {
  coverage: "none",
  delivery: { source: "live", dataAsOf: null },
  isDelayed: false,
  reach: { source: "live" },
}
