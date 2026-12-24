"use client"

import type {
  AdsAttributedAdsInput,
  ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { useAdsViewPreferences } from "../hooks/use-ads-view-preferences"
import {
  type CellContext,
  type CellValue,
  totalCell,
} from "../lib/ads-column-cells"
import {
  columnDef,
  columnHelpKey,
  columnLabelKey,
  OVERVIEW_CARD_IDS,
  type OverviewCardId,
} from "../lib/ads-columns"
import {
  NETWORK_LABELS,
  timeReportInstants,
  WHOLE_DAY_HOURS,
} from "../lib/ads-time-report"
import { CardGroup, MetricCard } from "./ads-metric-cards"
import { ReportValueLines } from "./ads-report-table-parts"
import { AdsViewSheet, AdsViewToggle } from "./ads-view-sheet"

const SKELETON_CARD_KEYS = ["a", "b", "c", "d"] as const

/** Our cards are our own numbers only; cost per order and revenue / spend need the network's spend. */
const isOwnCard = (id: OverviewCardId) => columnDef(id).kind === "own"

function CardValue({ value }: { value: CellValue }) {
  switch (value.kind) {
    case "text":
      return value.text
    case "lines":
      return <ReportValueLines lines={value.lines} />
    default:
      return "-"
  }
}

/** The networks whose spend the network cards do not include. */
const networksLeftOut = (report: ReadyAdsAttributedAds): string[] =>
  report.networkCoverage
    .filter((entry) => entry.state !== "connected")
    .map((entry) => NETWORK_LABELS[entry.network])

/**
 * Overview's cards of our numbers (and the network's spend next to them),
 * from the totals of `getAttributedAds` for the page's range, channel and
 * inboxes: the same totals as the Ads table. With an ad account picked, every
 * card (ours too) covers only that Meta account's rows, as the rest of
 * Overview does. "Edit cards" turns each one on or off for this member, saved
 * on the server; Reset is the default set.
 */
export function AdsOverviewCards({
  adAccountId,
  channel,
  inboxIds,
  range,
  workspaceId,
  workspaceTimezone,
}: {
  /** The Meta ad account picked on the page; undefined for all of them. */
  adAccountId?: string
  channel?: AdsAttributedAdsInput["channel"]
  inboxIds: readonly string[]
  range: { from: string; to: string }
  workspaceId: string
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const [editing, setEditing] = useState(false)
  const preferences = useAdsViewPreferences(workspaceId)
  // An ad account is a Meta one: its rows are Meta's only.
  const network: CellContext["network"] = adAccountId ? "meta" : null
  const query = useQuery(
    orpc.adsAPI.getAttributedAds.queryOptions({
      input: {
        workspaceId,
        ...timeReportInstants(
          { ...range, ...WHOLE_DAY_HOURS },
          workspaceTimezone,
        ),
        // Totals cover every row: the smallest level, one row per page.
        level: "campaign",
        ...(adAccountId ? { adAccountId, network: "meta" as const } : {}),
        channel,
        inboxIds: inboxIds.length > 0 ? [...inboxIds] : undefined,
        perPage: 1,
      },
      retry: 1,
    }),
  )
  const cards = preferences.overviewCards
  const toggle = (id: OverviewCardId, checked: boolean) =>
    preferences.saveOverviewCards(
      checked ? [...cards, id] : cards.filter((card) => card !== id),
    )

  const body = () => {
    if (query.isError) {
      return (
        <p className="text-destructive text-sm" role="alert">
          {t("messages.errorLoadingData")}{" "}
          <Button
            className="h-auto p-0"
            onClick={() => query.refetch()}
            type="button"
            variant="link"
          >
            {t("ads.time.error.retry")}
          </Button>
        </p>
      )
    }
    if (!(query.data && preferences.isReady)) {
      return (
        <div
          aria-busy="true"
          className="grid grid-cols-2 gap-2.5 md:grid-cols-4"
          data-testid="ads-overview-cards-skeleton"
        >
          {SKELETON_CARD_KEYS.map((key) => (
            <Skeleton className="h-[4.5rem]" key={key} />
          ))}
        </div>
      )
    }
    const report = query.data
    if (report.state === "tooLarge") {
      return (
        <p className="text-muted-foreground text-sm">
          {t(`ads.attributed.tooLarge.${report.reason}`)}
        </p>
      )
    }
    const context = { report, network, t, locale }
    const card = (id: OverviewCardId) => {
      const value = totalCell(id, context)
      return (
        <MetricCard
          hint={value.kind === "missing" ? value.reason : undefined}
          key={id}
          label={t(columnLabelKey(id))}
          source={isOwnCard(id) ? "conversations" : "facebook"}
          value={<CardValue value={value} />}
        />
      )
    }
    const ours = cards.filter(isOwnCard)
    const theirs = cards.filter((id) => !isOwnCard(id))
    const leftOut = networksLeftOut(report)
    const networkNote = () => {
      if (leftOut.length === 0) {
        return
      }
      return leftOut.length === report.networkCoverage.length
        ? t("ads.overviewCards.networkNone")
        : t("ads.overviewCards.networkLeftOut", {
            networks: leftOut.join(", "),
          })
    }
    return (
      <>
        {ours.length > 0 ? (
          <CardGroup swatch="bg-border" title={t("ads.attributed.groups.own")}>
            {ours.map(card)}
          </CardGroup>
        ) : null}
        {theirs.length > 0 ? (
          <CardGroup
            note={networkNote()}
            swatch="bg-blue-700 dark:bg-blue-300"
            title={t("ads.attributed.groups.network")}
          >
            {theirs.map(card)}
          </CardGroup>
        ) : null}
      </>
    )
  }

  return (
    <section
      aria-label={t("ads.overviewCards.label")}
      className="flex flex-col gap-3"
      data-testid="ads-overview-cards"
    >
      {preferences.isReady ? (
        <div className="flex justify-end">
          <Button
            onClick={() => setEditing(true)}
            type="button"
            variant="outline"
          >
            {t("ads.overviewCards.edit")}
          </Button>
        </div>
      ) : null}
      {body()}
      {preferences.isReady ? (
        <AdsViewSheet
          description={t("ads.overviewCards.description")}
          onOpenChange={setEditing}
          onReset={() => preferences.saveOverviewCards(null)}
          open={editing}
          title={t("ads.overviewCards.edit")}
        >
          <ul className="divide-y">
            {OVERVIEW_CARD_IDS.map((id) => (
              <AdsViewToggle
                checked={cards.includes(id)}
                // At least one card stays on.
                disabled={cards.length === 1 && cards[0] === id}
                help={t(columnHelpKey(id))}
                key={id}
                label={t(columnLabelKey(id))}
                onCheckedChange={(checked) => toggle(id, checked)}
              />
            ))}
          </ul>
        </AdsViewSheet>
      ) : null}
    </section>
  )
}
