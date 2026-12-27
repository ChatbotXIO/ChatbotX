"use client"

import type { AdsLevel } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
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
import { AdsChangeHistoryItem } from "./ads-change-history-item"

/** What a history list is about: one object, one ad account, or everything of the workspace. */
export type HistoryScope = {
  title: string
  network?: "meta" | "google" | "tiktok"
  level?: AdsLevel
  objectId?: string
  adAccountId?: string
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
  const changes = query.data?.pages.flatMap((page) => page.changes) ?? []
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
          <SheetDescription>{t("ads.history.description")}</SheetDescription>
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
          {query.data ? (
            <>
              {changes.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t("ads.history.empty")}
                </p>
              ) : (
                <ol aria-label={scope.title}>
                  {changes.map((change) => (
                    <AdsChangeHistoryItem
                      change={change}
                      isObjectShown={scope.objectId === undefined}
                      key={change.id}
                      me={me}
                    />
                  ))}
                </ol>
              )}
              <div className="flex flex-wrap gap-2">
                {query.hasNextPage ? (
                  <Button
                    disabled={query.isFetchingNextPage}
                    onClick={() => query.fetchNextPage()}
                    type="button"
                    variant="outline"
                  >
                    {query.isFetchingNextPage ? (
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
                  onClick={() => query.refetch()}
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
