"use client"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@chatbotx.io/ui/components/ui/accordion"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, ArrowRight, History, Loader2, Sparkles } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useContext, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { ChatStoreContext } from "@/features/chat/store/chat-store-provider"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateIntelligence } from "../hooks/use-intelligence"
import { intelligenceErrorKey } from "../lib/error-key"
import { stateKeys } from "../lib/labels"
import type { IntelligenceResource } from "../schema/resource"
import { AiInsightsIcon } from "./ai-insights-icon"
import { AnalysisDetails, type AnalysisSection } from "./analysis-details"
import { CustomerIssues } from "./customer-issues"
import { EvidenceLinks } from "./evidence-links"
import { HistorySelector } from "./history-selector"
import { OutcomeChip, PriorityChip } from "./issue-chips"

/** Attempts per analysis; after the last one nothing is scheduled. */
const MAX_ATTEMPTS = 3

export function InsightsPanel({
  workspaceId,
  conversationId,
}: {
  workspaceId: string
  conversationId: string
}) {
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const query = useQuery(
    orpc.conversationIntelligenceAPI.get.queryOptions({
      input: { workspaceId, id: conversationId },
      refetchInterval: (query) => {
        const data = query.state.data
        const episode = data?.episode
        if (!episode) {
          return false
        }
        if (episode.jobState === "running") {
          return 5000
        }
        if (
          episode.jobState === "pending" ||
          (episode.jobState === "failed" &&
            !data?.preview.blockedReason &&
            // With every attempt spent, only a person or new settings restart it.
            episode.attempts < MAX_ATTEMPTS)
        ) {
          return Math.max(
            5000,
            Math.min(60_000, new Date(episode.dueAt).getTime() - Date.now()),
          )
        }
        return false
      },
      refetchOnWindowFocus: "always",
    }),
  )
  // The poll refetches at dueAt, so the last fetch time is a fresh enough clock.
  const now = query.dataUpdatedAt
  const store = useContext(ChatStoreContext)
  const cache = useQueryClient()
  const latest = query.data ? (query.data.analysis?.id ?? null) : undefined
  const previous = useRef<string | null | undefined>(latest)
  useEffect(() => {
    if (!store) {
      return
    }
    const input = { workspaceId, id: conversationId }
    let timer: ReturnType<typeof setTimeout>
    const unsubscribe = store.subscribe((state, before) => {
      if (
        state.messagesConversationId !== conversationId ||
        before.messagesConversationId !== conversationId ||
        state.messages.at(-1)?.id === before.messages.at(-1)?.id
      ) {
        return
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        cache.invalidateQueries({
          queryKey: orpc.conversationIntelligenceAPI.get.key({ input }),
        })
        state.scheduleConversationHeadRefresh(workspaceId)
      }, 500)
    })
    return () => {
      unsubscribe()
      clearTimeout(timer)
    }
  }, [store, cache, workspaceId, conversationId])
  useEffect(() => {
    const changed =
      previous.current !== undefined && previous.current !== latest
    previous.current = latest
    if (!(changed && query.data && store)) {
      return
    }
    const input = { workspaceId, id: conversationId }
    const api = orpc.conversationIntelligenceAPI
    for (const key of [
      api.listIssues.key({ input }),
      api.listHistory.key({ input }),
      api.getIssue.key({ input }),
      api.listIssueEvents.key({ input }),
    ]) {
      cache.invalidateQueries({ queryKey: key })
    }
    store?.getState().scheduleConversationHeadRefresh(workspaceId)
  }, [cache, conversationId, workspaceId, store, latest, query.data])
  const [browsing, setBrowsing] = useState(false)
  // An open customer issue takes over the panel until the user goes back.
  const [issueId, setIssueId] = useState<string | null>(null)
  // Likewise an opened analysis section (Findings, Topics…).
  const [section, setSection] = useState<AnalysisSection | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const historical = useQuery(
    orpc.conversationIntelligenceAPI.getAnalysis.queryOptions({
      input: { workspaceId, id: conversationId, analysisId: selected ?? "0" },
      enabled: !!selected,
      staleTime: 0,
    }),
  )
  const [previewState, setPreviewState] = useState<IntelligenceResource | null>(
    null,
  )
  if (query.isError) {
    return (
      <div className="space-y-2 p-3 text-sm" role="alert">
        <p>{t(intelligenceErrorKey(query.error))}</p>
        <Button onClick={() => query.refetch()} variant="outline">
          {t("reload")}
        </Button>
      </div>
    )
  }
  if (!query.data) {
    return <Skeleton className="m-3 h-40" />
  }
  const state = query.data
  let analysis = state.analysis
  if (selected) {
    analysis = historical.isError ? null : (historical.data ?? null)
  }
  let statusKey: (typeof stateKeys)[keyof typeof stateKeys] | "empty" =
    "disabled"
  if (state.enabled) {
    statusKey = state.episode ? stateKeys[state.episode.jobState] : "empty"
  }
  const historicalView = !!selected && state.analysis?.id !== selected
  return (
    <div className="min-w-0 space-y-3 p-3 text-sm [overflow-wrap:anywhere]">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold text-base">
          <AiInsightsIcon className="size-5" />
          {t("insights")}
        </h2>
        {!(issueId || section) && (
          <Button
            aria-pressed={browsing}
            className="font-medium text-primary hover:bg-primary/10 hover:text-primary"
            onClick={() => {
              setBrowsing(!browsing)
              setSelected(null)
            }}
            size="sm"
            variant="ghost"
          >
            {browsing ? <ArrowLeft aria-hidden /> : <History aria-hidden />}
            {browsing ? t("back") : t("history")}
          </Button>
        )}
      </div>
      {/* Kept mounted while a section is open so its groups and focus survive. */}
      <div hidden={!!section}>
        <CustomerIssues
          conversationId={conversationId}
          key={`issues-${conversationId}`}
          onSelect={setIssueId}
          selected={issueId}
          workspaceId={workspaceId}
        />
      </div>
      {!issueId && (
        <>
          <div className="space-y-3" hidden={!!section}>
            <p className="border-t pt-3 font-medium text-[11px] text-muted-foreground uppercase tracking-wide">
              {t("conversationHistory")}
            </p>
            {browsing && (
              <HistorySelector
                conversationId={conversationId}
                key={`history-${conversationId}`}
                latestId={state.analysis?.id ?? null}
                onSelect={setSelected}
                selected={selected}
                workspaceId={workspaceId}
              />
            )}
            {selected && (
              <div role="status">
                {historical.isPending && <Skeleton className="h-20" />}
                {historical.isError && (
                  <p role="alert">
                    {t("sourceUnavailable")}{" "}
                    <Button onClick={() => historical.refetch()} variant="link">
                      {t("reload")}
                    </Button>
                  </p>
                )}
              </div>
            )}
            {!selected &&
              (!analysis ||
                statusKey !== "completed" ||
                state.stale ||
                state.sourceUnavailable) && (
                <div className="text-muted-foreground text-xs" role="status">
                  <Badge variant="secondary">{t(statusKey)}</Badge>
                  {state.episode?.errorCode && (
                    <p>
                      {t(
                        intelligenceErrorKey({
                          data: { reason: state.episode.errorCode },
                        }),
                      )}
                    </p>
                  )}
                  {state.stale && <p>{t("stale")}</p>}
                  {state.sourceUnavailable && <p>{t("sourceUnavailable")}</p>}
                </div>
              )}
            {!state.enabled && state.canAnalyze && (
              <Link
                className="text-primary underline"
                href={`/space/${workspaceId}/settings/conversation-intelligence`}
              >
                {t("manage")}
              </Link>
            )}
            {state.episode &&
              state.enabled &&
              !selected &&
              state.episode.jobState === "pending" && (
                <p className="text-muted-foreground text-xs">
                  {new Date(state.episode.dueAt).getTime() > now
                    ? t("due", {
                        date: format.dateTime(state.episode.dueAt, {
                          dateStyle: "short",
                          timeStyle: "short",
                        }),
                      })
                    : t("queued")}
                </p>
              )}
            {analysis && (
              <div className={cn("space-y-3", browsing && "border-t pt-3")}>
                {/* While browsing, the highlighted history row already shows
                    the title, date and latest/historical state. */}
                <div className="space-y-1" hidden={browsing}>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="wrap-anywhere font-semibold text-base">
                      {analysis.output.title}
                    </h3>
                    <time
                      className="shrink-0 pt-1 text-muted-foreground text-xs"
                      dateTime={new Date(analysis.analyzedAt).toISOString()}
                      title={`${format.dateTime(analysis.analyzedAt, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })} · ${analysis.model}`}
                    >
                      {format.dateTime(analysis.analyzedAt, {
                        month: "short",
                        day: "numeric",
                      })}
                    </time>
                  </div>
                  <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
                    <span
                      aria-hidden
                      className={cn(
                        "size-2 rounded-full",
                        historicalView
                          ? "bg-muted-foreground/50"
                          : "bg-emerald-500",
                      )}
                    />
                    {historicalView
                      ? t("historicalAnalysis")
                      : t("latestAnalysis")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <OutcomeChip outcome={analysis.output.outcome} />
                  <PriorityChip priority={analysis.output.priority} />
                </div>
                {analysis.output.nextAction && (
                  <section className="space-y-1 rounded-md bg-muted/60 p-2.5">
                    <h4 className="flex items-center gap-1.5 font-medium">
                      <ArrowRight
                        aria-hidden
                        className="size-4 shrink-0 text-primary rtl:rotate-180"
                      />
                      {t("nextAction")}
                    </h4>
                    <p className="whitespace-pre-wrap break-words">
                      {analysis.output.nextAction}
                    </p>
                  </section>
                )}
              </div>
            )}
            {analysis && (
              <Accordion defaultValue={["summary"]} multiple>
                <AccordionItem value="summary">
                  <AccordionTrigger className="py-2">
                    {t("summary")}
                  </AccordionTrigger>
                  <AccordionContent>
                    <p className="whitespace-pre-wrap break-words">
                      {analysis.output.summary}
                    </p>
                    <EvidenceLinks
                      analysisId={analysis.id}
                      conversationId={conversationId}
                      refs={analysis.output.refs}
                      workspaceId={workspaceId}
                    />
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            )}
          </div>
          {analysis && (
            <AnalysisDetails
              analysis={analysis}
              conversationId={conversationId}
              onSection={setSection}
              section={section}
              workspaceId={workspaceId}
            />
          )}
          <div className="space-y-3" hidden={!!section}>
            {analysis && (
              <p className="text-muted-foreground text-xs">
                {t("coverage", {
                  included: analysis.coverage.included,
                  total: analysis.coverage.eligible,
                })}
                {analysis.coverage.partial && <> {t("coverageIncomplete")}</>}
              </p>
            )}
            {state.canAnalyze && !selected && (
              <Button
                className="w-full"
                disabled={
                  !(state.enabled && state.episode) ||
                  state.sourceUnavailable ||
                  state.episode.jobState === "running"
                }
                onClick={() => {
                  setPreviewState(state)
                }}
                size="sm"
              >
                {state.episode?.jobState === "running" ? (
                  <Loader2 aria-hidden className="animate-spin" />
                ) : (
                  <Sparkles aria-hidden />
                )}
                {state.episode?.jobState === "running"
                  ? t("running")
                  : t("analyzeNow")}
              </Button>
            )}
          </div>
        </>
      )}
      {previewState && (
        <AnalyzeNowDialog
          conversationId={conversationId}
          key={conversationId}
          onOpenChange={(open) => {
            if (!open) {
              setPreviewState(null)
            }
          }}
          open
          state={previewState}
          workspaceId={workspaceId}
        />
      )}
    </div>
  )
}

function AnalyzeNowDialog({
  state,
  workspaceId,
  conversationId,
  open,
  onOpenChange,
}: {
  state: IntelligenceResource
  workspaceId: string
  conversationId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const tc = useTranslations("actions")
  const format = useFormatter()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const invalidate = useInvalidateIntelligence(workspaceId, conversationId)
  const analyze = async () => {
    if (!state.episode) {
      return
    }
    setBusy(true)
    setResult(null)
    try {
      const response = await client.conversationIntelligenceAPI.analyze({
        workspaceId,
        id: conversationId,
        episodeId: state.episode.id,
        expectedSourceRevision: state.episode.sourceRevision,
        expectedSettingsVersion: state.settingsVersion,
      })
      const labels = {
        reused: "reused",
        queued: "queued",
        running: "running",
      } as const
      await invalidate()
      // Success needs no more input here: confirm with a toast and close, so
      // the panel's own status shows the run.
      toast.success(t(labels[response.disposition]))
      onOpenChange(false)
    } catch (error) {
      setResult(t(intelligenceErrorKey(error)))
      await invalidate()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("analyzeNow")}</DialogTitle>
          <DialogDescription>{t("manualHint")}</DialogDescription>
        </DialogHeader>
        <p className="text-sm">
          {t("messageCount", {
            count: state.episode?.eligibleMessageCount ?? 0,
          })}
        </p>
        <p className="text-sm">
          {t("coverage", {
            included: state.preview.included,
            total: state.episode?.eligibleMessageCount ?? 0,
          })}
        </p>
        {state.preview.firstMessageAt && state.preview.lastMessageAt && (
          <p className="text-muted-foreground text-xs">
            {format.dateTime(new Date(state.preview.firstMessageAt), {
              dateStyle: "short",
              timeStyle: "short",
            })}
            {" – "}
            {format.dateTime(new Date(state.preview.lastMessageAt), {
              dateStyle: "short",
              timeStyle: "short",
            })}
          </p>
        )}
        <p className="text-muted-foreground text-sm">
          {state.preview.charge === "none" ? t("reused") : t("fees")}
        </p>
        {state.preview.blockedReason && (
          <p role="alert">
            {t(
              intelligenceErrorKey({
                data: { reason: state.preview.blockedReason },
              }),
            )}
          </p>
        )}
        {result && (
          <p className="text-sm" role="status">
            {result}
          </p>
        )}
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={() => onOpenChange(false)}
            variant="outline"
          >
            {tc("cancel")}
          </Button>
          <Button
            disabled={
              busy ||
              !state.episode ||
              !state.enabled ||
              !state.canAnalyze ||
              !!state.preview.blockedReason
            }
            onClick={analyze}
          >
            {busy ? t("running") : t("analyzeNow")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
