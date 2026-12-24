"use client"

import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { useTranslations } from "next-intl"
import { channelLabel } from "@/features/inboxes/lib/channel-label"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import { NETWORK_LABELS } from "../lib/ads-time-report"

/**
 * The report's filters as one line of text, on paper only: Print leaves the
 * filter controls off (`ads-print.css`), so the sheet still says what it shows.
 */
export function AdsPrintFilterSummary({
  channel,
  inboxIds,
  inboxOptions,
  level,
  network,
  range,
  search,
}: {
  channel: string | null
  inboxIds: readonly string[]
  inboxOptions: readonly AdsFactReportInboxOption[]
  /** The report level's own label (Ads tab only). */
  level?: string
  network: ContactActivityAdProvider | null
  /** Local date keys (YYYY-MM-DD), both inclusive. */
  range: { from: string; to: string }
  search?: string | null
}) {
  const t = useTranslations()
  const inboxNames = inboxOptions
    .filter((option) => inboxIds.includes(option.id))
    .map((option) => option.name)
  const parts = [
    `${t("ads.output.printSummary.dates")}: ${range.from} – ${range.to}`,
    level ? `${t("ads.attributed.levels.label")}: ${level}` : null,
    `${t("ads.time.filters.network")}: ${network ? NETWORK_LABELS[network] : t("ads.time.filters.allNetworks")}`,
    `${t("ads.analytics.channelFilter.label")}: ${channel ? channelLabel(channel) : t("ads.analytics.channelFilter.allChannels")}`,
    `${t("ads.analytics.inboxFilter.label")}: ${inboxNames.length > 0 ? inboxNames.join(", ") : t("ads.output.printSummary.allInboxes")}`,
    search ? `${t("ads.output.printSummary.search")}: ${search}` : null,
  ].filter((part) => part !== null)
  return (
    <p className="hidden text-sm print:block" data-testid="ads-print-summary">
      {parts.join(" · ")}
    </p>
  )
}
