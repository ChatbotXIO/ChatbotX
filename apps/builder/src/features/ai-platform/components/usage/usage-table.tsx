"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { PlatformAiUsageRow } from "@chatbotx.io/business/ai-platform"
import { platformAiProviders } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { grossMargin } from "../../lib/margin"
import { formatCredits } from "../../lib/transaction-format"
import { microToUsd } from "../../lib/usd"

const COLUMN_COUNT = 11

const providerLabel = (provider: string): string => {
  const parsed = platformAiProviders.safeParse(provider)
  return parsed.success ? aiProviderLabels[parsed.data] : provider
}

/**
 * One row per day × account × workspace × provider × model, newest first,
 * with the gross margin of each row; "Load more" follows the keyset cursor.
 */
export function UsageTable({
  rows,
  loading,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  rows: PlatformAiUsageRow[]
  loading: boolean
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const locale = useLocale()

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("aiPlatform.usage.day")}</TableHead>
              <TableHead>{t("aiPlatform.usage.account")}</TableHead>
              <TableHead>{t("aiPlatform.usage.workspace")}</TableHead>
              <TableHead>{t("aiPlatform.usage.provider")}</TableHead>
              <TableHead>{t("fields.model.label")}</TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.usage.calls")}
              </TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.usage.inputTokens")}
              </TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.usage.outputTokens")}
              </TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.usage.cost")}
              </TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.usage.credits")}
              </TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.usage.margin")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell
                  className="py-8 text-center text-muted-foreground"
                  colSpan={COLUMN_COUNT}
                >
                  {loading ? (
                    <Loader2Icon className="mx-auto size-4 animate-spin" />
                  ) : (
                    t("aiPlatform.usage.empty")
                  )}
                </TableCell>
              </TableRow>
            )}
            {rows.map((row) => {
              const margin = grossMargin(row)
              return (
                <TableRow
                  key={`${row.day}:${row.ownerId}:${row.workspaceId}:${row.provider}:${row.model}`}
                >
                  <TableCell className="whitespace-nowrap">{row.day}</TableCell>
                  <TableCell
                    className={cn(!row.ownerEmail && "text-muted-foreground")}
                  >
                    {row.ownerEmail ?? t("aiPlatform.usage.deletedAccount")}
                  </TableCell>
                  <TableCell>
                    <div
                      className={cn(
                        !row.workspaceName && "text-muted-foreground",
                      )}
                    >
                      {row.workspaceName ??
                        t("aiPlatform.usage.deletedWorkspace")}
                    </div>
                    <div className="font-mono text-muted-foreground text-xs">
                      {row.workspaceId}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {providerLabel(row.provider)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {row.model}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {format.number(row.calls)}
                    {row.audioDurationMs > 0 && (
                      <div className="text-muted-foreground text-xs">
                        {format.number(row.audioDurationMs / 1000, {
                          style: "unit",
                          unit: "second",
                          maximumFractionDigits: 3,
                        })}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {format.number(row.inputTokens)}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {format.number(row.outputTokens)}
                  </TableCell>
                  <TableCell className="text-end font-mono">
                    ${microToUsd(row.costMicroUsd)}
                  </TableCell>
                  <TableCell className="text-end font-mono">
                    {formatCredits(locale, row.creditsCharged)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-end font-mono",
                      margin && margin.microUsd < 0 && "text-destructive",
                    )}
                  >
                    {margin ? formatSignedUsd(margin.microUsd) : "—"}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {hasMore && (
        <Button
          className="self-center"
          disabled={loadingMore}
          onClick={onLoadMore}
          variant="outline"
        >
          {loadingMore && <Loader2Icon className="size-4 animate-spin" />}
          {t("aiPlatform.usage.loadMore")}
        </Button>
      )}
    </div>
  )
}

/** Exact micro-USD as `$0.0123` / `-$0.0123`. */
const formatSignedUsd = (microUsd: number): string =>
  microUsd < 0 ? `-$${microToUsd(-microUsd)}` : `$${microToUsd(microUsd)}`
