"use client"

import type { AdsLevel } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { NetworkCoverage } from "@chatbotx.io/business/ads-network-history/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useInfiniteQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { FilterSelect } from "@/components/filter-select"
import { useWorkspaceMembers } from "@/features/users/provider/user-hook"
import { orpc } from "@/lib/orpc/query"
import {
  HISTORY_FIELD_KEYS,
  type HistoryField,
} from "../lib/ads-change-history"
import { startOfDay, startOfNextDay } from "../lib/ads-entity-change"
import {
  coverageOf,
  eventMatchesField,
  HISTORY_DAYS,
  isNetworkHistoryNetwork,
  loadedFloorOf,
  mergeHistory,
  networkWindowOf,
  withinLoadedWindow,
} from "../lib/ads-network-history"
import { AdsChangeHistoryItem } from "./ads-change-history-item"
import { AdsNetworkHistoryItem } from "./ads-network-history-item"

/** What a history list is about: one object, one ad account, or everything of the workspace. */
export type HistoryScope = {
  title: string
  network?: "meta" | "google" | "tiktok"
  level?: AdsLevel
  objectId?: string
  adAccountId?: string
  /** The ad account to ask the network about (Meta needs it; Google reads the connected one): the network's own report is shown with ours when set. */
  networkAccountId?: string
}

const ALL = "all"
const MINE = "mine"
const TOKENS = "tokens"
const MEMBER_PREFIX = "member:"
const STATES = ["applied", "accepted", "unknown", "rejected"] as const
const STATE_FILTER_KEYS = {
  applied: "ads.history.filter.applied",
  accepted: "ads.history.filter.accepted",
  unknown: "ads.history.filter.unknown",
  rejected: "ads.history.filter.rejected",
} as const satisfies Record<(typeof STATES)[number], string>

/** The who-filter value as the API's actor filter; others' filters are an administrator's. */
function actorFilterOf(who: string, me: string) {
  if (who === MINE) {
    return { actorKind: "member" as const, actorId: me }
  }
  if (who === TOKENS) {
    return { actorKind: "token" as const }
  }
  return who.startsWith(MEMBER_PREFIX)
    ? { actorKind: "member" as const, actorId: who.slice(MEMBER_PREFIX.length) }
    : {}
}

/**
 * Our own history of changes (the builder, the API, the CLI, agents) of one
 * object, one ad account or the whole workspace, newest first, with filters by
 * person, field, result and date. Other people's names and ids are the
 * administrators' only (the server enforces it; the list just does not ask).
 */
export function AdsChangeHistorySheet({
  canSeeActors,
  me,
  onOpenChange,
  scope,
  workspaceId,
}: {
  canSeeActors: boolean
  /** The signed-in member's user id. */
  me: string
  onOpenChange: (open: boolean) => void
  scope: HistoryScope
  workspaceId: string
}) {
  const t = useTranslations()
  const fromId = useId()
  const toId = useId()
  const [who, setWho] = useState(ALL)
  const [field, setField] = useState<HistoryField | typeof ALL>(ALL)
  const [state, setState] = useState<(typeof STATES)[number] | typeof ALL>(ALL)
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const members = useWorkspaceMembers(workspaceId, { enabled: canSeeActors })
  const query = useInfiniteQuery({
    ...orpc.adsAPI.listChanges.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId,
        limit: 20,
        ...(scope.network ? { network: scope.network } : {}),
        ...(scope.level ? { level: scope.level } : {}),
        ...(scope.objectId ? { objectId: scope.objectId } : {}),
        ...(scope.adAccountId ? { adAccountId: scope.adAccountId } : {}),
        ...(field === ALL ? {} : { field }),
        ...(state === ALL ? {} : { state }),
        ...actorFilterOf(who, me),
        ...(from && startOfDay(from)
          ? { from: startOfDay(from) as string }
          : {}),
        ...(to && startOfNextDay(to)
          ? { to: startOfNextDay(to) as string }
          : {}),
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    }),
    retry: 1,
  })
  // What the network reports is shown with ours only where it can be asked (one network, one account) and
  // only while no filter excludes it: people and results are ours, a field narrows both lists.
  const networkName = isNetworkHistoryNetwork(scope.network ?? "")
    ? (scope.network as "meta" | "google")
    : null
  const isNetworkShown =
    networkName !== null &&
    (networkName === "google" || scope.networkAccountId !== undefined) &&
    who === ALL &&
    state === ALL
  const [openedAt, setOpenedAt] = useState(() => Date.now())
  const window = networkWindowOf({
    fromIso: from ? startOfDay(from) || null : null,
    toIso: to ? startOfNextDay(to) || null : null,
    nowMs: openedAt,
  })
  const networkQuery = useInfiniteQuery({
    ...orpc.adsAPI.listNetworkChanges.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId,
        network: networkName ?? "meta",
        ...(scope.networkAccountId
          ? { adAccountId: scope.networkAccountId }
          : {}),
        ...(scope.level ? { level: scope.level } : {}),
        ...(scope.objectId ? { objectId: scope.objectId } : {}),
        limit: 20,
        ...(cursor === undefined ? window : {}),
        cursor,
      }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    }),
    enabled: isNetworkShown,
  })
  const networkPages = isNetworkShown ? (networkQuery.data?.pages ?? []) : []
  const loadedEvents = networkPages.flatMap((page) => page.events)
  const events = loadedEvents.filter((event) => eventMatchesField(event, field))
  const coverage = coverageOf(networkPages.map((page) => page.coverage))
  // A network that cannot be read is not waited for: its notice says so, and our own older rows are not held behind it.
  const isNetworkMore =
    isNetworkShown &&
    networkQuery.hasNextPage &&
    coverage?.state !== "unavailable"
  const changes = query.data?.pages.flatMap((page) => page.changes) ?? []
  const entries = withinLoadedWindow(
    mergeHistory(events, changes),
    loadedFloorOf([
      {
        hasMore: query.hasNextPage,
        times: changes.map((change) => Date.parse(change.createdAt)),
      },
      {
        hasMore: isNetworkMore,
        // Every event loaded, before the field filter: the boundary is where the READ stopped, not where a match was.
        times: loadedEvents.map((event) => Date.parse(event.occurredAt)),
      },
    ]),
  )
  const hasMore = query.hasNextPage || isNetworkMore
  const isFetchingMore =
    query.isFetchingNextPage || networkQuery.isFetchingNextPage
  const loadMore = () => {
    if (query.hasNextPage) {
      query.fetchNextPage()
    }
    if (isNetworkMore) {
      networkQuery.fetchNextPage()
    }
  }
  const whoChoices = [
    { value: ALL, label: t("ads.history.who.everyone") },
    { value: MINE, label: t("ads.history.who.me") },
    ...(canSeeActors
      ? [
          { value: TOKENS, label: t("ads.history.who.tokens") },
          ...(members.data ?? [])
            .filter((member) => member.user.id !== me)
            .map((member) => ({
              value: `${MEMBER_PREFIX}${member.user.id}`,
              label: member.user.name ?? t("ads.history.actor.member"),
            })),
        ]
      : []),
  ]
  const hasFilters =
    who !== ALL || field !== ALL || state !== ALL || from !== "" || to !== ""

  return (
    <Sheet onOpenChange={onOpenChange} open>
      <SheetContent className="w-full gap-0 sm:max-w-lg">
        <SheetHeader className="border-b">
          <SheetTitle>{scope.title}</SheetTitle>
          <SheetDescription>
            {isNetworkShown
              ? t("ads.networkHistory.description", { days: HISTORY_DAYS })
              : t("ads.history.description")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          <search className="flex flex-wrap items-end gap-2">
            <FilterSelect
              className="min-w-36"
              label={t("ads.history.who.label")}
              onChange={setWho}
              options={whoChoices}
              size="default"
              value={who}
            />
            <FilterSelect
              className="min-w-36"
              label={t("ads.history.field.label")}
              onChange={setField}
              options={[
                { value: ALL, label: t("ads.history.field.all") },
                ...(Object.keys(HISTORY_FIELD_KEYS) as HistoryField[]).map(
                  (value) => ({
                    value,
                    label: t(HISTORY_FIELD_KEYS[value]),
                  }),
                ),
              ]}
              size="default"
              value={field}
            />
            <FilterSelect
              className="min-w-36"
              label={t("ads.history.filter.label")}
              onChange={setState}
              options={[
                { value: ALL, label: t("ads.history.filter.all") },
                ...STATES.map((value) => ({
                  value,
                  label: t(STATE_FILTER_KEYS[value]),
                })),
              ]}
              size="default"
              value={state}
            />
            <div className="flex flex-col gap-1">
              <Label className="text-xs" htmlFor={fromId}>
                {t("ads.history.from")}
              </Label>
              <Input
                className="w-40"
                id={fromId}
                max={to || undefined}
                onChange={(event) => setFrom(event.target.value)}
                type="date"
                value={from}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs" htmlFor={toId}>
                {t("ads.history.to")}
              </Label>
              <Input
                className="w-40"
                id={toId}
                min={from || undefined}
                onChange={(event) => setTo(event.target.value)}
                type="date"
                value={to}
              />
            </div>
            {hasFilters ? (
              <Button
                onClick={() => {
                  setWho(ALL)
                  setField(ALL)
                  setState(ALL)
                  setFrom("")
                  setTo("")
                }}
                type="button"
                variant="ghost"
              >
                {t("ads.performance.clearFilters")}
              </Button>
            ) : null}
          </search>
          {query.isError ? (
            <div className="flex flex-wrap items-center gap-2" role="alert">
              <span className="text-sm">{t("ads.history.error")}</span>
              <Button
                onClick={() => query.refetch()}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("ads.time.error.retry")}
              </Button>
            </div>
          ) : null}
          {query.isPending ? (
            <div
              aria-busy="true"
              className="flex flex-col gap-3"
              data-testid="history-skeleton"
            >
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : null}
          {query.data || networkPages.length > 0 ? (
            <>
              {isNetworkShown ? (
                <NetworkNotices
                  coverage={coverage}
                  hasEvents={events.length > 0}
                  isError={networkQuery.isError}
                  isPending={networkQuery.isPending}
                  isPeopleHidden={networkPages[0]?.peopleHidden === true}
                  isRetrying={networkQuery.isFetching}
                  onRetry={() =>
                    networkPages.length > 1
                      ? networkQuery.fetchNextPage()
                      : networkQuery.refetch()
                  }
                />
              ) : null}
              {entries.length === 0 &&
              !hasMore &&
              (!isNetworkShown || coverage?.state === "complete") ? (
                <p className="text-muted-foreground text-sm">
                  {t("ads.history.empty")}
                </p>
              ) : (
                <ol aria-label={scope.title}>
                  {entries.map((entry) =>
                    entry.source === "ours" ? (
                      <AdsChangeHistoryItem
                        change={entry.change}
                        isObjectShown={scope.objectId === undefined}
                        isSourceShown={isNetworkShown}
                        key={entry.change.id}
                        me={me}
                      />
                    ) : (
                      <AdsNetworkHistoryItem
                        event={entry.event}
                        isObjectShown={scope.objectId === undefined}
                        key={entry.event.eventKey}
                      />
                    ),
                  )}
                </ol>
              )}
              <div className="flex flex-wrap gap-2">
                {hasMore ? (
                  <Button
                    disabled={isFetchingMore}
                    onClick={loadMore}
                    type="button"
                    variant="outline"
                  >
                    {isFetchingMore ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    ) : null}
                    {t("ads.history.more")}
                  </Button>
                ) : null}
                <Button
                  disabled={query.isRefetching}
                  onClick={() => {
                    query.refetch()
                    if (isNetworkShown) {
                      // A new window (the default one ends at now) is a new read.
                      setOpenedAt(Date.now())
                      networkQuery.refetch()
                    }
                  }}
                  type="button"
                  variant="ghost"
                >
                  {t("ads.history.refresh")}
                </Button>
              </div>
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** What the network's side says besides its events: it could not be read, it is cut, who is hidden, and that its origin is unknown. */
function NetworkNotices({
  coverage,
  hasEvents,
  isError,
  isPending,
  isPeopleHidden,
  isRetrying,
  onRetry,
}: {
  coverage: NetworkCoverage | null
  hasEvents: boolean
  isError: boolean
  isPending: boolean
  isPeopleHidden: boolean
  isRetrying: boolean
  onRetry: () => void
}) {
  const t = useTranslations()
  return (
    <>
      {isPending ? <Skeleton aria-busy="true" className="h-10 w-full" /> : null}
      {isError && !coverage ? (
        <div className="flex flex-wrap items-center gap-2" role="status">
          <p className="text-sm">
            {t("ads.networkHistory.unavailable.providerUnavailable")}
          </p>
          <Button
            disabled={isRetrying}
            onClick={onRetry}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("ads.time.error.retry")}
          </Button>
        </div>
      ) : null}
      {coverage?.state === "unavailable" ? (
        <div className="flex flex-wrap items-center gap-2" role="status">
          <p className="text-sm">
            {t(`ads.networkHistory.unavailable.${coverage.reason}`)}
          </p>
          <Button
            disabled={isRetrying}
            onClick={onRetry}
            size="sm"
            type="button"
            variant="outline"
          >
            {isRetrying ? <Loader2Icon className="animate-spin" /> : null}
            {t("ads.time.error.retry")}
          </Button>
        </div>
      ) : null}
      {coverage?.state === "partial" ? (
        <p className="text-amber-700 text-xs dark:text-amber-400" role="status">
          {t("ads.networkHistory.partial")}
        </p>
      ) : null}
      {hasEvents ? (
        <p className="text-muted-foreground text-xs">
          {t("ads.networkHistory.originUnknown")}
        </p>
      ) : null}
      {hasEvents && isPeopleHidden ? (
        <p className="text-muted-foreground text-xs">
          {t("ads.networkHistory.peopleHidden")}
        </p>
      ) : null}
    </>
  )
}
