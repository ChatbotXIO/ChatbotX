"use client"

import type {
  PlatformAiUsageRow,
  PlatformAiUsageTotals,
} from "@chatbotx.io/business/ai-platform"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { listAiPlatformUsageAction } from "../../actions/list-usage.action"
import { summarizeAiPlatformUsageAction } from "../../actions/summarize-usage.action"
import { useUsageFilters } from "../../hooks/use-usage-filters"
import type {
  AiPlatformScopeKind,
  ListAiPlatformUsageInput,
} from "../../schema/action"
import { UsageFilters } from "./usage-filters"
import { UsageSummary } from "./usage-summary"
import { UsageTable } from "./usage-table"

type UsageCursor = ListAiPlatformUsageInput["cursor"]

/**
 * The Usage sub-page: filters (in the URL), the totals of everything they
 * match, and the rows, read-only. Reloads whenever the applied filters change.
 */
export function UsageView({ scopeKind }: { scopeKind: AiPlatformScopeKind }) {
  const t = useTranslations()
  const { query, setQuery, input, valid } = useUsageFilters()
  const [rows, setRows] = useState<PlatformAiUsageRow[]>([])
  const [nextCursor, setNextCursor] = useState<UsageCursor>()
  const [totals, setTotals] = useState<PlatformAiUsageTotals>()
  const [appending, setAppending] = useState(false)

  const onError = ({ error }: { error: { serverError?: string } }) => {
    toast.error(error.serverError ?? t("aiPlatform.errors.generic"))
  }

  const list = useAction(listAiPlatformUsageAction.bind(null, scopeKind), {
    onSuccess: ({ data }) => {
      if (!data) {
        return
      }
      setRows((current) => (appending ? [...current, ...data.rows] : data.rows))
      setNextCursor(data.nextCursor)
    },
    onError,
  })
  const summary = useAction(
    summarizeAiPlatformUsageAction.bind(null, scopeKind),
    {
      onSuccess: ({ data }) => setTotals(data),
      onError,
    },
  )

  const filterKey = JSON.stringify(input)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload once per applied filter set
  useEffect(() => {
    if (!valid) {
      return
    }
    setAppending(false)
    setRows([])
    setNextCursor(undefined)
    setTotals(undefined)
    list.execute(input)
    summary.execute(input)
  }, [filterKey])

  return (
    <div className="flex flex-col gap-4">
      <UsageFilters input={input} query={query} setQuery={setQuery} />
      <UsageSummary totals={totals} />
      <UsageTable
        hasMore={Boolean(nextCursor)}
        loading={list.isPending && !appending}
        loadingMore={list.isPending && appending}
        onLoadMore={() => {
          if (!nextCursor) {
            return
          }
          setAppending(true)
          list.execute({ ...input, cursor: nextCursor })
        }}
        rows={rows}
      />
    </div>
  )
}
