"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useFormatter, useTranslations } from "next-intl"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"

/** Conversation history: one row per session, opening its latest valid analysis. */
export function HistorySelector({
  workspaceId,
  conversationId,
  selected,
  latestId,
  onSelect,
}: {
  workspaceId: string
  conversationId: string
  selected: string | null
  latestId: string | null
  onSelect: (id: string | null) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const history = useInfiniteQuery({
    staleTime: 0,
    queryKey: orpc.conversationIntelligenceAPI.listHistory.key({
      input: { workspaceId, id: conversationId },
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listHistory({
        workspaceId,
        id: conversationId,
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
  return (
    <section className="min-w-0 space-y-2">
      {history.isLoading && <Skeleton className="h-10" />}
      {history.data?.pages[0]?.items.length === 0 && (
        <p className="text-muted-foreground text-xs">{t("empty")}</p>
      )}
      {history.isError && (
        <Button onClick={() => history.refetch()} size="sm" variant="outline">
          {t("reload")}
        </Button>
      )}
      <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
        {!history.isError &&
          history.data?.pages
            .flatMap((page) => page.items)
            .map((episode) => {
              // With nothing picked yet, the latest analysis is the one shown below.
              const active =
                !!episode.latestAnalysisId &&
                episode.latestAnalysisId === (selected ?? latestId)
              const latest =
                !!episode.latestAnalysisId &&
                episode.latestAnalysisId === latestId
              return (
                <li key={episode.id}>
                  <Button
                    aria-pressed={active}
                    className={cn(
                      "h-auto w-full min-w-0 flex-col items-stretch gap-1 whitespace-normal rounded-none border-s-4 border-s-transparent px-3 py-2.5 text-start font-normal hover:bg-muted/60",
                      active && "border-s-primary bg-primary/5",
                    )}
                    disabled={!episode.latestAnalysisId}
                    onClick={() => onSelect(episode.latestAnalysisId)}
                    variant="ghost"
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="wrap-anywhere line-clamp-2 font-medium">
                        {episode.title ?? t("conversation")}
                      </span>
                      <time
                        className="shrink-0 pt-0.5 text-muted-foreground text-xs"
                        dateTime={new Date(episode.startedAt).toISOString()}
                        title={format.dateTime(episode.startedAt, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      >
                        {format.dateTime(episode.startedAt, {
                          month: "short",
                          day: "numeric",
                        })}
                      </time>
                    </span>
                    <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
                      <span
                        aria-hidden
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          latest ? "bg-emerald-500" : "bg-muted-foreground/40",
                        )}
                      />
                      {episode.latestAnalysisId
                        ? t(latest ? "latestAnalysis" : "historicalAnalysis")
                        : t("pending")}
                    </span>
                  </Button>
                </li>
              )
            })}
      </ul>
      {history.hasNextPage && (
        <Button
          disabled={history.isFetchingNextPage}
          onClick={() => history.fetchNextPage()}
          size="sm"
          variant="outline"
        >
          {t("loadMore")}
        </Button>
      )}
    </section>
  )
}
