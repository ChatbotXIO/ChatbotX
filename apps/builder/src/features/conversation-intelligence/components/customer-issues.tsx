"use client"
import { issueGroup } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleX,
  Handshake,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { intelligenceErrorKey } from "../lib/error-key"
import {
  commitmentStates,
  eventKey,
  resolutionSources,
  statusChange,
} from "../lib/labels"
import { EvidenceLinks } from "./evidence-links"
import { OutcomeChip, PriorityChip, priorityBar } from "./issue-chips"
import { IssueEditor } from "./issue-editor"

/** Awaiting verification amber, verified green, cancelled grey. */
const commitmentTone = {
  PENDING:
    "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  VERIFIED:
    "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  CANCELLED: "bg-muted text-muted-foreground line-through",
} as const satisfies Record<keyof typeof commitmentStates, string>

const sectionLabel =
  "font-medium text-[11px] text-muted-foreground uppercase tracking-wide"

/** A collapsible group whose chevron sits on the right. */
function Group({
  open,
  onOpenChange,
  trigger,
  className,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <Collapsible className={className} onOpenChange={onOpenChange} open={open}>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 py-2 text-start">
        {trigger}
        <ChevronDown
          aria-hidden
          className="ms-auto size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

export function CustomerIssues({
  workspaceId,
  conversationId,
  selected,
  onSelect,
}: {
  workspaceId: string
  conversationId: string
  /** The issue shown in place of the list; the panel hides everything else meanwhile. */
  selected: string | null
  onSelect: (id: string | null) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const capabilities = useQuery(
    orpc.conversationIntelligenceAPI.getCapabilities.queryOptions({
      input: { workspaceId },
    }),
  )
  const list = useInfiniteQuery({
    queryKey: orpc.conversationIntelligenceAPI.listIssues.key({
      input: {
        workspaceId,
        id: conversationId,
        section: "issues",
        sort: "priority",
      },
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listIssues({
        workspaceId,
        id: conversationId,
        section: "issues",
        sort: "priority",
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: 0,
  })
  const [showAll, setShowAll] = useState(false)
  const { isFetching, isError, fetchNextPage } = list
  // A fast response may batch both fetching transitions into a single render.
  const nextCursor = list.data?.pages.at(-1)?.nextCursor
  // A database count alone can expose issues whose evidence is no longer readable.
  // Continue only while the user explicitly requests the full list for this chat.
  useEffect(() => {
    if (!showAll) {
      return
    }
    if (isError || !nextCursor) {
      setShowAll(false)
    } else if (!isFetching) {
      fetchNextPage({ cancelRefetch: false })
    }
  }, [showAll, nextCursor, isFetching, isError, fetchNextPage])
  const actions = useTranslations("actions")
  const standalone = useInfiniteQuery({
    queryKey: orpc.conversationIntelligenceAPI.listIssues.key({
      input: { workspaceId, id: conversationId, section: "commitments" },
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listIssues({
        workspaceId,
        id: conversationId,
        section: "commitments",
        commitmentsBefore: pageParam,
      }),
    getNextPageParam: (page) => page.nextCommitmentsCursor ?? undefined,
    staleTime: 0,
  })
  const commitments = [
    ...new Map(
      standalone.data?.pages.flatMap((page) =>
        page.commitments.map((item) => [item.id, item] as const),
      ),
    ).values(),
  ]
  // Group state lives here so it survives the drill-in, which unmounts the list.
  const [sectionOpen, setSectionOpen] = useState(true)
  const [resolvedOpen, setResolvedOpen] = useState(false)
  const [closedOpen, setClosedOpen] = useState(false)
  // The issue last opened: tinted and focused again on the way back to the list.
  const [recent, setRecent] = useState<string | null>(null)
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const previous = useRef(selected)
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) {
      setRecent(selected)
      // Lead keyboard and screen-reader users into the detail, scrolled into view.
      back.current?.focus()
    } else if (previous.current) {
      rows.current.get(previous.current)?.focus()
    }
    previous.current = selected
    if (selected) {
      return
    }
    // The tint only marks where the user came back to; fade it out shortly.
    const timer = setTimeout(() => setRecent(null), 2500)
    return () => clearTimeout(timer)
  }, [selected])
  if (capabilities.isPending) {
    return <Skeleton className="h-12" />
  }
  if (capabilities.isError) {
    return (
      <div role="alert">
        {t(intelligenceErrorKey(capabilities.error))}
        <Button onClick={() => capabilities.refetch()} variant="link">
          {t("reload")}
        </Button>
      </div>
    )
  }
  const items = list.isError
    ? []
    : [
        ...new Map(
          list.data?.pages.flatMap((page) =>
            page.items.map((item) => [item.id, item] as const),
          ),
        ).values(),
      ]
  if (selected) {
    return (
      <div className="min-w-0 space-y-3 border-t pt-2">
        <Button
          className="-ms-2 font-medium text-primary hover:bg-primary/10 hover:text-primary"
          onClick={() => onSelect(null)}
          ref={back}
          size="sm"
          variant="ghost"
        >
          <ArrowLeft aria-hidden className="rtl:rotate-180" />
          {t("issues")}
        </Button>
        <IssueDetail
          capabilities={capabilities.data}
          conversationId={conversationId}
          issueId={selected}
          key={selected}
          onSelect={onSelect}
          options={items}
          workspaceId={workspaceId}
        />
      </div>
    )
  }
  const groups = Map.groupBy(items, issueGroup)
  const count = (value: number) =>
    list.hasNextPage ? `≥${value}` : String(value)
  const open = groups.get("OPEN") ?? []
  const resolved = groups.get("RESOLVED") ?? []
  const closed = groups.get("CLOSED") ?? []
  const renderRow = (issue: (typeof items)[number]) => (
    <li key={issue.id}>
      <Button
        className={cn(
          "h-auto w-full min-w-0 justify-start gap-2 whitespace-normal rounded-none border-s-4 px-3 py-2.5 text-start font-normal hover:bg-muted/60",
          issueGroup(issue) === "RESOLVED"
            ? "border-s-emerald-500"
            : priorityBar[issue.priority],
          recent === issue.id &&
            "bg-amber-50 hover:bg-amber-100/70 dark:bg-amber-950/30 dark:hover:bg-amber-950/50",
        )}
        data-priority={issue.priority}
        onClick={() => onSelect(issue.id)}
        ref={(node) => {
          if (node) {
            rows.current.set(issue.id, node)
          } else {
            rows.current.delete(issue.id)
          }
        }}
        variant="ghost"
      >
        <span className="min-w-0 flex-1 space-y-1.5">
          <span className="wrap-anywhere line-clamp-2 block font-medium">
            {issue.title}
          </span>
          <span className="flex flex-wrap items-center gap-1">
            <OutcomeChip outcome={issue.outcome} />
            <PriorityChip priority={issue.priority} />
            {issue.occurrenceCount > 1 && (
              <span
                className="text-muted-foreground text-xs tabular-nums"
                title={t("mentionedTimes", { count: issue.occurrenceCount })}
              >
                <span aria-hidden>×{issue.occurrenceCount}</span>
                <span className="sr-only">
                  {t("mentionedTimes", { count: issue.occurrenceCount })}
                </span>
              </span>
            )}
          </span>
        </span>
        <ChevronRight
          aria-hidden
          className="shrink-0 text-muted-foreground rtl:rotate-180"
        />
      </Button>
    </li>
  )
  return (
    <Group
      className="min-w-0 border-t"
      onOpenChange={setSectionOpen}
      open={sectionOpen}
      trigger={
        <span className="font-semibold">
          {t("issues")} {list.isSuccess && `(${count(items.length)})`}
        </span>
      }
    >
      <div className="space-y-2 pb-2">
        {list.isPending && <Skeleton className="h-20" />}
        {list.isError && (
          <p role="alert">
            {t(intelligenceErrorKey(list.error))}{" "}
            <Button onClick={() => list.refetch()} variant="link">
              {t("reload")}
            </Button>
          </p>
        )}
        {!list.isError && list.data && !list.hasNextPage && !items.length ? (
          <p className="text-muted-foreground">{t("noIssues")}</p>
        ) : (
          !!items.length && (
            <>
              <p className={sectionLabel}>
                {t("openIssues")} · {count(open.length)}
              </p>
              {open.length ? (
                <ul className="divide-y overflow-hidden rounded-md border">
                  {open.map(renderRow)}
                </ul>
              ) : (
                <p className="text-muted-foreground text-xs">
                  {t("noOpenIssues")}
                </p>
              )}
            </>
          )
        )}
        {standalone.isPending && <Skeleton className="h-12" />}
        {standalone.isError && (
          <p role="alert">
            {t(intelligenceErrorKey(standalone.error))}{" "}
            <Button onClick={() => standalone.refetch()} variant="link">
              {t("reload")}
            </Button>
          </p>
        )}
        {!standalone.isError && !!commitments.length && (
          <>
            <p className={cn(sectionLabel, "pt-2")}>
              {t("standaloneCommitments")} · {standalone.hasNextPage && "≥"}
              {commitments.length}
            </p>
            <ul className="divide-y overflow-hidden rounded-md border">
              {commitments.map((commitment) => (
                <li
                  className="space-y-1 border-s-4 border-s-sky-400 px-3 py-2.5"
                  key={commitment.id}
                >
                  <div className="flex items-start gap-2">
                    <Handshake
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                    <p className="min-w-0 flex-1 font-medium">
                      {commitment.description}
                    </p>
                  </div>
                  <p className="flex flex-wrap items-center gap-1 text-muted-foreground text-xs">
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 font-medium",
                        commitmentTone[commitment.state],
                      )}
                    >
                      {t(commitmentStates[commitment.state])}
                    </span>
                    {commitment.responsibleParty}
                  </p>
                  {commitment.analysisId && (
                    <EvidenceLinks
                      analysisId={commitment.analysisId}
                      conversationId={commitment.conversationId}
                      refs={commitment.refs}
                      workspaceId={workspaceId}
                    />
                  )}
                  {capabilities.data.canVerify &&
                    commitment.state !== "CANCELLED" && (
                      <IssueEditor
                        commitment={commitment}
                        conversationId={conversationId}
                        onDone={() => onSelect(null)}
                        options={items}
                        workspaceId={workspaceId}
                      />
                    )}
                </li>
              ))}
            </ul>
          </>
        )}
        {standalone.hasNextPage && (
          <Button
            disabled={standalone.isFetchingNextPage}
            onClick={() => standalone.fetchNextPage()}
            size="sm"
            variant="outline"
          >
            {t("loadMore")} · {t("commitments")}
          </Button>
        )}
        {!!items.length && (
          <Group
            className="border-t"
            onOpenChange={setResolvedOpen}
            open={resolvedOpen}
            trigger={
              <>
                <CircleCheck
                  aria-hidden
                  className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400"
                />
                <span className="font-medium">
                  {t("resolvedIssues")} ({count(resolved.length)})
                </span>
              </>
            }
          >
            {!!resolved.length && (
              <ul className="divide-y overflow-hidden rounded-md border">
                {resolved.map(renderRow)}
              </ul>
            )}
          </Group>
        )}
        {!!closed.length && (
          <Group
            className="border-t"
            onOpenChange={setClosedOpen}
            open={closedOpen}
            trigger={
              <>
                <CircleX
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="font-medium">
                  {t("closedIssues")} ({count(closed.length)})
                </span>
              </>
            }
          >
            <ul className="divide-y overflow-hidden rounded-md border">
              {closed.map(renderRow)}
            </ul>
          </Group>
        )}
        {list.hasNextPage && (
          <div className="flex flex-wrap gap-1">
            <Button
              disabled={list.isFetchingNextPage}
              onClick={() => list.fetchNextPage()}
              size="sm"
              variant="outline"
            >
              {t("loadMoreIssues")}
            </Button>
            <Button
              onClick={() => setShowAll(!showAll)}
              size="sm"
              variant="link"
            >
              {showAll ? actions("cancel") : t("allIssues")}
            </Button>
          </div>
        )}
      </div>
    </Group>
  )
}

type IssueOptions = Awaited<
  ReturnType<typeof client.conversationIntelligenceAPI.listIssues>
>["items"]
function IssueDetail({
  workspaceId,
  conversationId,
  issueId,
  options,
  capabilities,
  onSelect,
}: {
  workspaceId: string
  conversationId: string
  issueId: string
  options: IssueOptions
  capabilities: { canEdit: boolean; canVerify: boolean }
  onSelect: (id: string) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const actorLabel = (event: {
    actorKind: "AI" | "MEMBER" | "SYSTEM"
    actorName: string | null
  }) => {
    if (event.actorKind === "AI") {
      return t("events.ai")
    }
    return event.actorKind === "MEMBER" && event.actorName
      ? event.actorName
      : t("events.system")
  }
  const detail = useQuery(
    orpc.conversationIntelligenceAPI.getIssue.queryOptions({
      input: { workspaceId, id: conversationId, issueId },
      staleTime: 0,
    }),
  )
  const [auditOpen, setAuditOpen] = useState(false)
  const events = useInfiniteQuery({
    enabled: auditOpen,
    staleTime: 0,
    queryKey: orpc.conversationIntelligenceAPI.listIssueEvents.key({
      input: { workspaceId, id: conversationId, issueId },
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listIssueEvents({
        workspaceId,
        id: conversationId,
        issueId,
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
  if (
    detail.isError &&
    (!detail.data || intelligenceErrorKey(detail.error) !== "error")
  ) {
    return (
      <p role="alert">
        {t(intelligenceErrorKey(detail.error))}{" "}
        <Button onClick={() => detail.refetch()} variant="link">
          {t("reload")}
        </Button>
      </p>
    )
  }
  if (!detail.data) {
    return <Skeleton className="h-28" />
  }
  const data = detail.data
  return (
    <div className="min-w-0 space-y-3">
      {detail.isError && <p role="alert">{t("issueError")}</p>}
      <div
        className={cn(
          "space-y-2 border-s-4 ps-3",
          data.issue.outcome === "RESOLVED"
            ? "border-s-emerald-500"
            : priorityBar[data.issue.priority],
        )}
      >
        <h4 className="wrap-anywhere font-semibold text-base">
          {data.issue.title}
        </h4>
        <div className="flex flex-wrap items-center gap-1">
          <OutcomeChip outcome={data.issue.outcome} />
          <PriorityChip priority={data.issue.priority} />
        </div>
        {data.issue.outcome === "RESOLVED" && data.issue.resolutionSource && (
          <p className="text-muted-foreground text-xs">
            {t("resolutionSource")}:{" "}
            {t(resolutionSources[data.issue.resolutionSource])}
          </p>
        )}
      </div>
      {capabilities.canEdit && (
        <IssueEditor
          conversationId={conversationId}
          detail={data}
          onDone={(id) => {
            if (id) {
              onSelect(id)
            }
          }}
          options={options}
          workspaceId={workspaceId}
        />
      )}
      {!!data.occurrences.length && (
        <p className={sectionLabel}>{t("evidence")}</p>
      )}
      {data.occurrences.map((occurrence) => (
        <div className="border-s-2 ps-2" key={occurrence.id}>
          <EvidenceLinks
            analysisId={occurrence.analysisId}
            conversationId={occurrence.conversationId}
            refs={occurrence.refs}
            workspaceId={workspaceId}
          />
          {occurrence.proposedIssueId && <p>{t("reviewMatch")}</p>}
        </div>
      ))}
      {!!data.commitments.length && (
        <p className={cn(sectionLabel, "border-t pt-3")}>{t("commitments")}</p>
      )}
      {data.commitments.map((commitment) => (
        <div
          className="space-y-1 border-s-2 border-s-sky-400 ps-2"
          key={commitment.id}
        >
          <p className="font-medium">{commitment.description}</p>
          <p className="flex flex-wrap items-center gap-1 text-muted-foreground text-xs">
            <span
              className={cn(
                "rounded px-1.5 py-0.5 font-medium",
                commitmentTone[commitment.state],
              )}
            >
              {t(commitmentStates[commitment.state])}
            </span>
            {commitment.responsibleParty}
            {commitment.dueAt && (
              <>
                {" · "}
                {format.dateTime(commitment.dueAt, {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </>
            )}
          </p>
          {commitment.analysisId && (
            <EvidenceLinks
              analysisId={commitment.analysisId}
              conversationId={commitment.conversationId}
              refs={commitment.refs}
              workspaceId={workspaceId}
            />
          )}
          {capabilities.canVerify && commitment.state !== "CANCELLED" && (
            <IssueEditor
              commitment={commitment}
              conversationId={conversationId}
              onDone={() => onSelect(issueId)}
              options={options}
              workspaceId={workspaceId}
            />
          )}
        </div>
      ))}
      <Group
        className="border-t"
        onOpenChange={setAuditOpen}
        open={auditOpen}
        trigger={<span className="font-medium">{t("issueHistory")}</span>}
      >
        {events.isLoading && <Skeleton className="h-10" />}
        {events.isError && (
          <p role="alert">
            {t(intelligenceErrorKey(events.error))}{" "}
            <Button onClick={() => events.refetch()} variant="link">
              {t("reload")}
            </Button>
          </p>
        )}
        {!events.isError &&
          events.data?.pages
            .flatMap((page) => page.items)
            .map((event) => {
              const change = statusChange(event)
              return (
                <div
                  className="space-y-0.5 border-s-2 py-1 ps-3 text-xs"
                  key={event.id}
                >
                  <p>
                    <span className="font-medium">
                      {t(eventKey(event, data.issue.id))}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      · {actorLabel(event)} ·{" "}
                      {format.dateTime(event.createdAt, {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </span>
                  </p>
                  {change && (
                    <p>
                      {t("events.statusChanged", {
                        before: t(change.before),
                        after: t(change.after),
                      })}
                    </p>
                  )}
                  {event.type !== "DETECTED" && (
                    <p className="text-muted-foreground">{event.reason}</p>
                  )}
                </div>
              )
            })}
        {events.hasNextPage && (
          <Button onClick={() => events.fetchNextPage()} variant="outline">
            {t("loadMore")}
          </Button>
        )}
      </Group>
    </div>
  )
}
