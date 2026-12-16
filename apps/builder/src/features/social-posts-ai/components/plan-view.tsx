"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import type { PlanDays } from "@chatbotx.io/utils/posting-slots"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { ProviderAvatar } from "@/features/social-accounts/components/provider-avatar"
import { connectTabPath } from "@/features/social-accounts/lib/connect-route"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import { flattenDestinations } from "@/features/social-posts/lib/publish-destination-options"
import { useLeaveGuard } from "@/hooks/use-leave-guard"
import { useAiStatus } from "../hooks/use-ai-status"
import {
  useContentPlan,
  useCreatePlan,
  useLatestPlanId,
  useReplacePlanItem,
  useRestorePlanItem,
  useSkipPlanItem,
  useStartPlanDrafts,
} from "../hooks/use-content-plan"
import { useDefaultDestinations } from "../hooks/use-default-destinations"
import { usePostsAiErrorMessage } from "../hooks/use-posts-ai-error-message"
import { countLines, groupByWeek, type PlanLine } from "../lib/plan-lines"
import { AiConnectLink } from "./ai-connect-link"
import { LoadError } from "./load-error"
import { NeedsAiNote } from "./needs-ai-note"
import { NeedsInputNote } from "./needs-input-note"
import { OwnDatesSheet } from "./own-dates-sheet"
import { PlanChangeDialog } from "./plan-change-dialog"
import { PlanForm } from "./plan-form"
import { PlanLineCard } from "./plan-line-card"

const DEFAULT_DAYS: PlanDays = 30
const DEFAULT_PER_WEEK = 3
/** Lines shown before "See all", so a month does not bury the button. */
const COLLAPSED_LINES = 4

const planPath = (workspaceId: string, planId: string) =>
  `/space/${workspaceId}/posts/plan?plan=${planId}`

const PlanSkeleton = () => (
  <div aria-busy className="space-y-2.5">
    <Skeleton className="h-11 w-2/3 rounded-full" />
    {[0, 1, 2, 3].map((item) => (
      <Skeleton className="h-20 w-full rounded-xl" key={item} />
    ))}
  </div>
)

/**
 * "Content plan" (screen G): how long and how often, the posts AI lined up by
 * week (change or skip each), and the one button that writes the drafts.
 * Progress comes from `getPlan` and the `socialPostPlanChanged` event; nothing
 * is polled. Making a plan and asking for another idea are paid AI calls, made
 * only when the seller presses their button, one call per press with a fresh key.
 */
export const PlanView = ({
  planId: planIdFromAddress,
  readOnly = false,
  timezone,
  workspaceId,
}: {
  /** From the address (`?plan=`); the newest plan of the workspace when absent. */
  planId?: string
  readOnly?: boolean
  /** The workspace's time zone: the earliest start date is today in it. */
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi")
  const format = useFormatter()
  const errorMessage = usePostsAiErrorMessage()
  const planErrors = useTranslations("socialPostsAi.plan.errors")
  const aiErrors = useTranslations("composer.aiErrors")

  const latest = useLatestPlanId(workspaceId, !planIdFromAddress)
  const planId = planIdFromAddress ?? latest.data ?? null
  const plan = useContentPlan(workspaceId, planId)
  const destinations = usePublishDestinations(workspaceId)
  const defaults = useDefaultDestinations(workspaceId)
  const allDestinations = flattenDestinations(destinations.data?.items ?? [])

  const status = useAiStatus(workspaceId)
  const needsAi = status.data?.ai.canWrite === false

  const create = useCreatePlan()
  const skip = useSkipPlanItem()
  const restore = useRestorePlanItem()
  const replace = useReplacePlanItem()
  const start = useStartPlanDrafts()

  const [days, setDays] = useState<PlanDays>(DEFAULT_DAYS)
  const [perWeek, setPerWeek] = useState(DEFAULT_PER_WEEK)
  const [startDate, setStartDate] = useState("")
  /** The pages the seller picked; `null` until they touch the picker. */
  const [pickedIds, setPickedIds] = useState<readonly string[] | null>(null)
  const destinationIds = pickedIds ?? defaults.ids
  const [language, setLanguage] = useState<string | null>(null)
  const [ownDatesOpen, setOwnDatesOpen] = useState(false)
  const [planningAgain, setPlanningAgain] = useState(false)
  const [changing, setChanging] = useState<PlanLine | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [needsDescription, setNeedsDescription] = useState(false)
  // A made plan resets the form, so "unsaved" means "touched and not made".
  const { dialog: leaveGuardDialog, navigate } = useLeaveGuard(
    days !== DEFAULT_DAYS ||
      perWeek !== DEFAULT_PER_WEEK ||
      startDate !== "" ||
      pickedIds !== null ||
      language !== null,
  )

  const messageOf = (error: unknown): string => {
    const code = errorCodeOf(error)
    return planErrors.has(code) ? planErrors(code) : errorMessage(code)
  }

  const askCreate = () => {
    setNeedsDescription(false)
    // One paid call per press: a new key every time, so a retry after an error is a new call.
    create.mutate(
      {
        days,
        destinations: [...destinationIds],
        idempotencyKey: crypto.randomUUID(),
        language: language ?? undefined,
        postsPerWeek: perWeek,
        workspaceId,
        ...(startDate ? { startDate } : {}),
      },
      {
        onSuccess: (result) => {
          if (result.plan) {
            setDays(DEFAULT_DAYS)
            setPerWeek(DEFAULT_PER_WEEK)
            setStartDate("")
            setPickedIds(null)
            setLanguage(null)
            setPlanningAgain(false)
            navigate(planPath(workspaceId, result.plan.id))
          } else {
            setNeedsDescription(true)
          }
        },
      },
    )
  }

  const header = (
    <header className="space-y-1">
      <h1 className="font-bold text-2xl tracking-tight">{t("plan.title")}</h1>
      <p className="text-[13px] text-muted-foreground">{t("plan.intro")}</p>
    </header>
  )

  const form = (
    <>
      {needsAi ? (
        <NeedsAiNote workspaceId={workspaceId}>
          {aiErrors("notConnected")}
        </NeedsAiNote>
      ) : null}
      <PlanForm
        days={days}
        destinationIds={destinationIds}
        disabled={readOnly || needsAi}
        groups={destinations.data?.items ?? []}
        language={language}
        onCreate={askCreate}
        onDaysChange={setDays}
        onDestinationToggle={(id) =>
          // From the latest value: a saved set of pages toggles several at once.
          setPickedIds((picked) => {
            const ids = picked ?? defaults.ids
            return ids.includes(id)
              ? ids.filter((item) => item !== id)
              : [...ids, id]
          })
        }
        onLanguageChange={setLanguage}
        onPerWeekChange={setPerWeek}
        onStartDateChange={setStartDate}
        pending={create.isPending}
        perWeek={perWeek}
        startDate={startDate}
        timezone={timezone}
        workspaceId={workspaceId}
      />
    </>
  )
  const createError = create.isError ? (
    <p
      className="flex flex-wrap items-center gap-2 text-destructive text-sm"
      role="alert"
    >
      {messageOf(create.error)}
      <AiConnectLink
        code={errorCodeOf(create.error)}
        workspaceId={workspaceId}
      />
    </p>
  ) : null
  const thin = needsDescription ? (
    <NeedsInputNote
      trailing={
        <Link
          className="min-h-8 pointer-coarse:min-h-11 content-center font-semibold underline"
          href={`/space/${workspaceId}/posts/ai-profile`}
        >
          {t("plan.thinAction")}
        </Link>
      }
    >
      {t("plan.thinTitle")}
    </NeedsInputNote>
  ) : null

  const body = (() => {
    if (latest.isError) {
      return <LoadError onRetry={() => latest.refetch()} />
    }
    if (planIdFromAddress === undefined && latest.isPending) {
      return <PlanSkeleton />
    }
    // No plan yet (or the seller asked for a new one): the form is the screen.
    if (planId === null || planningAgain) {
      if (defaults.isError) {
        return <LoadError onRetry={defaults.refetch} />
      }
      if (defaults.isPending) {
        return <PlanSkeleton />
      }
      return (
        <div className="space-y-3">
          {planId === null ? (
            <p className="text-[13px] text-muted-foreground">
              {t("plan.emptyHint")}
            </p>
          ) : null}
          {thin}
          {form}
          {createError}
          <Button
            onClick={() => setOwnDatesOpen(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("occasions.title")}
          </Button>
          {ownDatesOpen ? (
            <OwnDatesSheet
              onOpenChange={setOwnDatesOpen}
              open
              workspaceId={workspaceId}
            />
          ) : null}
        </div>
      )
    }
    if (plan.isError) {
      return <LoadError onRetry={() => plan.refetch()} />
    }
    if (!plan.data) {
      return <PlanSkeleton />
    }
    return null
  })()

  if (body !== null) {
    return (
      <div className="w-full space-y-3 pb-8">
        {header}
        {body}
        {leaveGuardDialog}
      </div>
    )
  }

  const data = plan.data
  if (!data) {
    return null
  }
  const counts = countLines(data.items)
  const hitDailyLimit = data.items.some(
    (line) =>
      line.status === "failed" && line.errorCode === "aiDailyLimitReached",
  )
  const planDestinations = data.destinationIds.flatMap((id) =>
    allDestinations.filter((destination) => destination.id === id),
  )
  const drafting = data.status === "drafting" && !data.stalled
  /** Lines without a draft are left, and nobody is writing them now. */
  const canWrite = counts.planned > 0 && !drafting
  const lastLine = data.items.at(-1)
  const weeks = groupByWeek(data.items, new Date().toISOString().slice(0, 10))
  const hidden = expanded ? 0 : Math.max(0, data.items.length - COLLAPSED_LINES)
  let remaining = expanded ? data.items.length : COLLAPSED_LINES
  const busyId =
    (skip.isPending && skip.variables?.itemId) ||
    (restore.isPending && restore.variables?.itemId) ||
    null
  const day = (dateKey: string) =>
    format.dateTime(new Date(`${dateKey}T00:00:00Z`), {
      day: "2-digit",
      month: "2-digit",
      timeZone: "UTC",
    })

  const closeChange = () => {
    setChanging(null)
    replace.reset()
    skip.reset()
  }
  const changeFailure = replace.error ?? skip.error
  const changeError = changeFailure ? messageOf(changeFailure) : null
  const weekTitle = (offset: number, weekStart: string): string => {
    if (offset === 0) {
      return t("plan.week.this")
    }
    return offset === 1
      ? t("plan.week.next")
      : t("plan.week.of", { date: day(weekStart) })
  }

  return (
    <div className="flex min-h-full w-full flex-col">
      {header}
      <div className="flex-1 space-y-3 pt-2 pb-6">
        {planDestinations.length > 0 ? (
          <ul
            aria-label={t("plan.destinationsLabel")}
            className="flex flex-wrap gap-2"
          >
            {planDestinations.map((destination) => (
              <li
                className="flex min-h-9 items-center gap-1.5 rounded-full border bg-card px-3 text-[13px]"
                key={destination.id}
              >
                <ProviderAvatar
                  avatar={destination.avatar}
                  className="size-5"
                  provider={destination.provider}
                />
                {destination.name}
              </li>
            ))}
          </ul>
        ) : null}
        {data.items.length > 0 && lastLine ? (
          <p className="text-[13px] text-muted-foreground">
            {t("plan.summary", {
              count: data.items.length,
              from: day(data.items[0].date),
              to: day(lastLine.date),
            })}
          </p>
        ) : null}
        {data.shortfallReason ? (
          <NeedsInputNote
            trailing={
              <Link
                className="min-h-8 pointer-coarse:min-h-11 content-center font-semibold underline"
                href={connectTabPath(workspaceId)}
              >
                {t("plan.shortfallAction")}
              </Link>
            }
          >
            {t("plan.shortfall", {
              planned: data.plannedCount,
              requested: data.requestedCount,
            })}
          </NeedsInputNote>
        ) : null}
        {hitDailyLimit ? (
          <NeedsInputNote tone="muted">
            {t("plan.dailyLimitNote")}
          </NeedsInputNote>
        ) : null}
        {counts.needsInput > 0 ? (
          <NeedsInputNote>
            {t("plan.needsInputStrip", { count: counts.needsInput })}
          </NeedsInputNote>
        ) : null}
        {data.stalled ? (
          <NeedsInputNote
            trailing={
              <Button
                disabled={readOnly || start.isPending}
                onClick={() => start.mutate({ id: data.id, workspaceId })}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("plan.startAgain")}
              </Button>
            }
          >
            <b>{t("plan.stalledTitle")}</b> {t("plan.stalledBody")}
          </NeedsInputNote>
        ) : null}
        {start.isError ? (
          <p
            className="flex flex-wrap items-center gap-2 text-destructive text-sm"
            role="alert"
          >
            {messageOf(start.error)}
            <AiConnectLink
              code={errorCodeOf(start.error)}
              workspaceId={workspaceId}
            />
          </p>
        ) : null}
        {skip.isError || restore.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {messageOf(skip.error ?? restore.error)}
          </p>
        ) : null}

        {weeks.map((week) => {
          const shown = week.lines.slice(0, Math.max(0, remaining))
          remaining -= shown.length
          if (shown.length === 0) {
            return null
          }
          return (
            <section
              aria-labelledby={`week-${week.weekStart}`}
              key={week.weekStart}
            >
              <h2
                className="mt-1 mb-2 font-semibold text-muted-foreground text-xs uppercase tracking-wider"
                id={`week-${week.weekStart}`}
              >
                {weekTitle(week.offset, week.weekStart)}
              </h2>
              <ul className="space-y-2">
                {shown.map((line) => (
                  <PlanLineCard
                    busy={busyId === line.id}
                    key={line.id}
                    line={line}
                    onChange={() => setChanging(line)}
                    onRestore={() =>
                      restore.mutate({
                        id: data.id,
                        itemId: line.id,
                        workspaceId,
                      })
                    }
                    readOnly={readOnly}
                    workspaceId={workspaceId}
                  />
                ))}
              </ul>
            </section>
          )
        })}

        {hidden > 0 || expanded ? (
          <div className="flex items-center justify-between rounded-xl border bg-card px-3.5 text-[13px]">
            <span className="text-muted-foreground">
              {expanded ? "" : t("plan.more", { count: hidden })}
            </span>
            <Button
              onClick={() => setExpanded(!expanded)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {expanded ? t("plan.showLess") : t("plan.seeAll")}
            </Button>
          </div>
        ) : null}

        {data.status === "done" && counts.planned === 0 ? (
          <NeedsInputNote
            tone="muted"
            trailing={
              <Link
                className="font-semibold text-primary underline"
                href={`/space/${workspaceId}/posts/calendar`}
              >
                {t("plan.seeCalendar")}
              </Link>
            }
          >
            {t("plan.done", { count: counts.written })}
          </NeedsInputNote>
        ) : null}
        {createError}
        {thin}
      </div>

      <footer className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background py-3">
        {drafting ? (
          <p
            className="flex w-full items-center gap-2 font-semibold text-sm"
            role="status"
          >
            <Loader2Icon aria-hidden className="size-4 animate-spin" />
            {t("plan.progress", {
              done: counts.written,
              total: counts.total,
            })}
          </p>
        ) : null}
        {canWrite ? (
          <Button
            disabled={readOnly || start.isPending}
            onClick={() => start.mutate({ id: data.id, workspaceId })}
            size="sm"
            type="button"
          >
            {start.isPending ? (
              <Loader2Icon aria-hidden className="animate-spin" />
            ) : null}
            {t("plan.writeDrafts", { count: counts.planned })}
          </Button>
        ) : null}
        <Button
          disabled={readOnly || drafting}
          onClick={() => setPlanningAgain(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("plan.newPlan")}
        </Button>
        {canWrite ? (
          <p className="text-muted-foreground text-xs">{t("plan.writeNote")}</p>
        ) : null}
      </footer>

      <PlanChangeDialog
        errorMessage={changeError}
        line={changing}
        onClose={closeChange}
        onReplace={() =>
          changing &&
          replace.mutate(
            {
              id: data.id,
              idempotencyKey: crypto.randomUUID(),
              itemId: changing.id,
              workspaceId,
            },
            { onSuccess: closeChange },
          )
        }
        onSkip={() =>
          changing &&
          skip.mutate(
            { id: data.id, itemId: changing.id, workspaceId },
            { onSuccess: closeChange },
          )
        }
        pending={replace.isPending || skip.isPending}
      />
      {leaveGuardDialog}
    </div>
  )
}
