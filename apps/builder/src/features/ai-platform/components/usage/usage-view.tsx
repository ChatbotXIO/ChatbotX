"use client"

import type { PlatformAiUsageRow } from "@chatbotx.io/business/ai-platform"
import { Button } from "@chatbotx.io/ui/components/ui/button"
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
  SummarizeAiPlatformUsageInput,
} from "../../schema/action"
import { Transactions } from "./transactions"
import { UsageFilters } from "./usage-filters"
import { UsageSummary } from "./usage-summary"
import { UsageTable } from "./usage-table"

export function UsageView({ scopeKind }: { scopeKind: AiPlatformScopeKind }) {
  const t = useTranslations()
  const { query, setQuery, input, valid } = useUsageFilters()
  // Remount on applied changes so a slow previous page or summary cannot
  // overwrite results for a different filter, data source, or scope.
  const key = JSON.stringify([scopeKind, query.history, input])
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold text-lg">
          {query.history
            ? t("aiPlatform.transactions.history")
            : t("aiPlatform.tabs.transactions")}
        </h2>
        <Button
          onClick={() =>
            setQuery({
              history: !query.history,
              free: null,
              feature: null,
              status: null,
            })
          }
          variant="outline"
        >
          {query.history
            ? t("aiPlatform.tabs.transactions")
            : t("aiPlatform.transactions.history")}
        </Button>
      </div>
      <UsageFilters
        input={input}
        key={JSON.stringify(query)}
        query={query}
        setQuery={setQuery}
      />
      {valid &&
        (query.history ? (
          <DailyHistory input={input} key={key} scopeKind={scopeKind} />
        ) : (
          <Transactions input={input} key={key} scopeKind={scopeKind} />
        ))}
    </div>
  )
}

function DailyHistory({
  scopeKind,
  input,
}: {
  scopeKind: AiPlatformScopeKind
  input: SummarizeAiPlatformUsageInput
}) {
  const t = useTranslations()
  const [rows, setRows] = useState<PlatformAiUsageRow[]>([])
  const [nextCursor, setNextCursor] =
    useState<ListAiPlatformUsageInput["cursor"]>()

  const onError = ({ error }: { error: { serverError?: string } }) => {
    toast.error(error.serverError ?? t("aiPlatform.errors.generic"))
  }

  const list = useAction(listAiPlatformUsageAction.bind(null, scopeKind), {
    onSuccess: ({ data }) => {
      if (!data) {
        return
      }
      setRows((current) =>
        nextCursor ? [...current, ...data.rows] : data.rows,
      )
      setNextCursor(data.nextCursor)
    },
    onError,
  })
  const summary = useAction(
    summarizeAiPlatformUsageAction.bind(null, scopeKind),
    { onError },
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: parent keys by applied filters
  useEffect(() => {
    list.execute(input)
  }, [])

  const totals = summary.result.data
  return (
    <>
      <Button
        className="self-end"
        disabled={summary.isPending}
        onClick={() => summary.execute(input)}
        variant="outline"
      >
        {t("aiPlatform.transactions.viewSummary")}
      </Button>
      {totals && (
        <UsageSummary
          totals={{ ...totals, costMicroUsd: String(totals.costMicroUsd) }}
        />
      )}
      <UsageTable
        hasMore={Boolean(nextCursor)}
        loading={list.isPending && !nextCursor}
        loadingMore={list.isPending && Boolean(nextCursor)}
        onLoadMore={() => list.execute({ ...input, cursor: nextCursor })}
        rows={rows}
      />
    </>
  )
}
