import type {
  AttributedAdsRow,
  ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"

type Level = ReadyAdsAttributedAds["level"]
type Operation =
  ReadyAdsAttributedAds["networkCapabilities"][number]["operations"][number]

/** The network's id of a row at the report's level; null for an `Ad unknown` row. */
export function entityIdOf(row: AttributedAdsRow, level: Level): string | null {
  switch (level) {
    case "ad":
      return row.adKey
    case "adSet":
      return row.adSetId
    case "campaign":
      return row.campaignId
    default:
      return level satisfies never
  }
}

/** The switch values a network reads as on and off (Meta `ACTIVE` / `PAUSED`, Google `ENABLED` / `PAUSED`, TikTok `ENABLE` / `DISABLE`). */
const ON_OFF: Record<string, boolean> = {
  ACTIVE: true,
  ENABLED: true,
  ENABLE: true,
  PAUSED: false,
  DISABLE: false,
}

/** The row's own switch as last read, or null when it is not a plain on/off (archived, deleted, unread). */
export const switchStateOf = (
  configuredStatus: string | null,
): boolean | null =>
  configuredStatus === null ? null : (ON_OFF[configuredStatus] ?? null)

/**
 * Whether this API performs `operation` for the row's network at this level:
 * the network's documented action, a handler that exists (`operations`), and
 * an id. The member's permission is checked by the caller.
 */
export function rowSupports(
  report: ReadyAdsAttributedAds,
  row: AttributedAdsRow,
  operation: Operation,
): row is AttributedAdsRow & { network: ContactActivityAdProvider } {
  if (row.network === null || entityIdOf(row, report.level) === null) {
    return false
  }
  const network = report.networkCapabilities.find(
    (entry) => entry.network === row.network,
  )
  return (
    network?.operations.includes(operation) === true &&
    (operation !== "updateEntityStatus" ||
      (network.actions.status ?? []).includes(report.level))
  )
}
