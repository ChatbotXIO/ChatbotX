"use client"

import type { AiCreditUsageQuery } from "@chatbotx.io/business/ai-platform/client"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { defaultAiCreditDates, formatAiCredit } from "../lib/format"
import { AiCreditBalance } from "./balance"
import { AiCreditChart } from "./chart"
import { AiCreditFilters } from "./filters"
import { AiCreditDetail, AiCreditHistory } from "./history"

export function AiCreditReport() {
  const t = useTranslations("aiCreditUsage")
  const locale = useLocale()
  const cache = useQueryClient()
  const [query, setQuery] = useState<AiCreditUsageQuery>(() =>
    defaultAiCreditDates(),
  )
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined])
  const [callId, setCallId] = useState<string>()
  const overview = useQuery({
    ...orpc.aiCreditUsageAPI.getOverview.queryOptions({ input: query }),
    staleTime: 0,
    refetchOnWindowFocus: "always",
  })
  const pageInput = { ...query, cursor: cursors.at(-1) }
  const history = useQuery({
    ...orpc.aiCreditUsageAPI.listTransactions.queryOptions({
      input: pageInput,
    }),
    staleTime: 0,
    refetchOnWindowFocus: "always",
  })
  const download = useMutation({
    mutationFn: async () =>
      await client.aiCreditUsageAPI.exportTransactions(query),
    onSuccess: (result) => {
      const url = URL.createObjectURL(
        new Blob([result.csv], { type: "text/csv;charset=utf-8" }),
      )
      const link = document.createElement("a")
      link.href = url
      link.download = result.filename
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
  })
  const data = overview.isError ? undefined : overview.data
  const exportTooLong =
    Date.parse(query.to) - Date.parse(query.from) >= 31 * 86_400_000
  const refresh = () => {
    overview.refetch()
    history.refetch()
    cache.invalidateQueries({
      queryKey: orpc.aiCreditUsageAPI.getBalance.queryKey(),
    })
  }
  return (
    <div className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold text-lg">{t("title")}</h1>
        <Button
          disabled={overview.isFetching || history.isFetching}
          onClick={refresh}
          size="sm"
          variant="outline"
        >
          {t("refresh")}
        </Button>
      </header>
      <AiCreditBalance />
      <AiCreditFilters
        onApply={(value) => {
          setQuery(value)
          setCursors([undefined])
          setCallId(undefined)
          download.reset()
        }}
        overview={data}
        query={query}
      />
      <details className="text-muted-foreground text-xs">
        <summary className="w-fit cursor-pointer">{t("reportNotes")}</summary>
        <div className="mt-2 space-y-1">
          <p>{t("coverage")}</p>
          <p>{t("semantics")}</p>
          <p>{t("featureHint")}</p>
        </div>
      </details>
      {overview.isPending && (
        <p aria-busy="true" role="status">
          {t("loading")}
        </p>
      )}
      {overview.isError && (
        <p className="text-destructive text-sm" role="alert">
          {t("loadError")}
        </p>
      )}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              [
                t("creditsUsed"),
                formatAiCredit(data.total.creditsCharged, locale),
              ],
              [
                t("calls"),
                new Intl.NumberFormat(locale).format(data.total.calls),
              ],
              [
                t("pending"),
                new Intl.NumberFormat(locale).format(data.total.pending),
              ],
            ].map(([label, value]) => (
              <div className="rounded-lg border p-4" key={label}>
                <p className="text-muted-foreground text-sm">{label}</p>
                <p className="mt-1 font-semibold text-2xl tabular-nums">
                  {value}
                </p>
              </div>
            ))}
          </div>
          {data.total.calls === 0 && (
            <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
              {t("empty")}
            </p>
          )}
          {data.total.calls > 0 && data.total.pending === data.total.calls && (
            <p className="text-sm" role="status">
              {t("pendingOnly")}
            </p>
          )}
          {data.total.calls > 0 &&
            data.total.freeCalls === data.total.calls && (
              <p className="text-sm" role="status">
                {t("freeOnly")}
              </p>
            )}
          {data.allocations.length > 0 && (
            <details className="rounded-lg border p-4">
              <summary className="cursor-pointer font-medium">
                {t("allocation")}
              </summary>
              <ul className="mt-3 space-y-2">
                {data.allocations.map((row) => (
                  <li
                    className="flex flex-wrap justify-between gap-2 text-sm"
                    key={row.workspaceId ?? "other"}
                  >
                    <span>
                      {row.workspaceId === null
                        ? t("otherWorkspaces")
                        : (row.workspaceName ??
                          `${t("unavailableWorkspace")} (${row.workspaceId})`)}
                    </span>
                    <span className="tabular-nums">
                      {formatAiCredit(row.creditsCharged, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {data.total.calls > 0 && <AiCreditChart overview={data} />}
        </>
      )}
      <section className="min-w-0 rounded-lg border p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">{t("history")}</h2>
          <Button
            disabled={download.isPending || exportTooLong}
            onClick={() => download.mutate()}
            size="sm"
            variant="outline"
          >
            {download.isPending ? t("exporting") : t("export")}
          </Button>
        </div>
        <p className="mb-3 text-muted-foreground text-xs">{t("exportHint")}</p>
        {download.isError && (
          <p className="text-destructive text-sm" role="alert">
            {t("exportError")}
          </p>
        )}
        {history.isPending && (
          <p aria-busy="true" role="status">
            {t("loading")}
          </p>
        )}
        {history.isError && (
          <p className="text-destructive text-sm" role="alert">
            {t("loadError")}
          </p>
        )}
        {history.data && !history.isError && (
          <>
            {history.data.rows.length ? (
              <AiCreditHistory onSelect={setCallId} rows={history.data.rows} />
            ) : (
              <p className="py-4 text-muted-foreground text-sm">{t("empty")}</p>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <Button
                disabled={cursors.length === 1 || history.isFetching}
                onClick={() => setCursors((current) => current.slice(0, -1))}
                size="sm"
                variant="outline"
              >
                {t("previous")}
              </Button>
              <Button
                disabled={!history.data.nextCursor || history.isFetching}
                onClick={() => {
                  if (history.data.nextCursor) {
                    setCursors((current) => [
                      ...current,
                      history.data.nextCursor ?? undefined,
                    ])
                  }
                }}
                size="sm"
                variant="outline"
              >
                {t("next")}
              </Button>
            </div>
          </>
        )}
      </section>
      {callId && (
        <AiCreditDetail
          callId={callId}
          onClose={() => setCallId(undefined)}
          query={query}
        />
      )}
    </div>
  )
}
