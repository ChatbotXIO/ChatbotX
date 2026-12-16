"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import { AD_METRICS, formatCount } from "../lib/format-ads-metric"
import { AdRowMenu, type ChannelRowAction } from "./ads-row-menu"

const ROWS_PER_STEP = 50

/** Ads listed by the conversations our own data ties to them, each with its row menu (Retarget, channel action). */
export function AdConversationsTable({
  broadcastAction,
  inboxes,
  note,
  onRetarget,
  range,
  rows,
  title,
  workspaceId,
}: {
  /** The channel action to offer in the row menu; absent when the member cannot use it. */
  broadcastAction?: ChannelRowAction
  /** The inboxes selected in the Inbox filter: a channel action only targets these. */
  inboxes: readonly AdsInboxOption[]
  note?: string
  /** Offered when Retarget can run (a Meta ad account exists); absent otherwise. */
  onRetarget?: (adId: string) => void
  range: { from: string; to: string }
  /** `adId` null is the conversations that cannot be tied to an ad. */
  rows: readonly { adId: string | null; conversations: number }[]
  title: string
  workspaceId: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const [visibleCount, setVisibleCount] = useState(ROWS_PER_STEP)

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 px-0">
        <h2 className="px-4 font-medium text-base">{title}</h2>
        {note ? (
          <p className="px-4 text-muted-foreground text-sm">{note}</p>
        ) : null}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">
                {t("ads.performance.table.adId")}
              </TableHead>
              <TableHead className="whitespace-normal text-right" scope="col">
                {t(AD_METRICS.conversations.labelKey)}
              </TableHead>
              <TableHead className="w-12" scope="col">
                <span className="sr-only">
                  {t("ads.performance.table.actions")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.slice(0, visibleCount).map((row) => {
              const { adId } = row
              return (
                <TableRow key={adId ?? "unattributed"}>
                  <TableCell>
                    {adId ?? t("ads.performance.table.unattributed")}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCount(locale, row.conversations)}
                  </TableCell>
                  <TableCell>
                    {adId && (onRetarget || broadcastAction) ? (
                      <AdRowMenu
                        adId={adId}
                        broadcastAction={broadcastAction}
                        inboxes={inboxes}
                        name={adId}
                        onRetarget={onRetarget && (() => onRetarget(adId))}
                        range={range}
                        workspaceId={workspaceId}
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        {rows.length > visibleCount ? (
          <div className="px-4">
            <Button
              onClick={() => setVisibleCount(visibleCount + ROWS_PER_STEP)}
              type="button"
              variant="outline"
            >
              {t("actions.loadMore")}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
