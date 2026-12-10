"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Calendar } from "@chatbotx.io/ui/components/ui/calendar"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  AI_SERIES_MAX_DATES,
  AI_SERIES_TOPIC_MAX_LENGTH,
} from "@chatbotx.io/utils/ai-series-schedule"
import { useQuery } from "@tanstack/react-query"
import { CalendarPlusIcon, Loader2Icon, XIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { toast } from "sonner"
import type { z } from "zod"
import {
  formatLocalDate,
  toLocalDateString,
  toPickerDate,
} from "@/components/recurrence/local-date"
import { todayIn } from "@/components/recurrence/recurrence-defaults"
import { DestinationPicker } from "@/features/social-posts/components/destination-picker"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import type { aiSeriesResource } from "@/features/social-posts/schema"
import { useLeaveGuard } from "@/hooks/use-leave-guard"
import { orpc } from "@/lib/orpc/query"
import { useCreateAiSeries, useUpdateAiSeries } from "../hooks/use-ai-series"
import { usePostsAiErrorMessage } from "../hooks/use-posts-ai-error-message"
import {
  type AiSeriesFormProblem,
  type AiSeriesFormState,
  DEFAULT_AI_SERIES_FORM,
  formOfSeries,
  problemOfForm,
  scheduleOfForm,
  seriesAiCost,
  WEEK_ORDER,
  weekdayLabel,
} from "../lib/ai-series-form"
import { integrationsPath } from "../lib/integrations-path"
import { AiInUseLine } from "./ai-in-use-line"
import { LoadError } from "./load-error"
import { NeedsInputNote } from "./needs-input-note"
import { PostLanguageChips } from "./post-language-chips"

const IDEAS = [
  "socialPostsAi.series.topicIdeas.product",
  "socialPostsAi.series.topicIdeas.questions",
  "socialPostsAi.series.topicIdeas.behindScenes",
] as const
const KINDS = [
  { kind: "daily", label: "socialPostsAi.series.kind.daily" },
  { kind: "weekdays", label: "socialPostsAi.series.kind.weekdays" },
  { kind: "dates", label: "socialPostsAi.series.kind.dates" },
] as const satisfies readonly {
  kind: AiSeriesFormState["kind"]
  label: string
}[]
const REASONS = {
  dates: "socialPostsAi.series.reason.dates",
  destination: "socialPostsAi.series.reason.destination",
  time: "socialPostsAi.series.reason.time",
  topic: "socialPostsAi.series.reason.topic",
  weekdays: "socialPostsAi.series.reason.weekdays",
} as const satisfies Record<AiSeriesFormProblem, string>
const SERIES_ERRORS = {
  aiSeriesEnded: "socialPostsAi.series.errors.aiSeriesEnded",
  aiSeriesLimitReached: "socialPostsAi.series.errors.aiSeriesLimitReached",
} as const

const chip =
  "flex h-8 items-center justify-center rounded-md border px-3 font-medium text-sm shadow-xs outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60"
const chipOn = "border-primary bg-primary/10 text-primary hover:bg-primary/10"
const groupLabel =
  "mb-1.5 font-semibold text-muted-foreground text-xs uppercase tracking-wider"

const toggled = <Item,>(list: readonly Item[], item: Item): Item[] =>
  list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item]

/**
 * "Recurring AI posts" (screen 21): where to publish, what to write about and
 * when, then the one button that turns the schedule on. The series is created
 * through the same procedure the public API has; the AI only prepares each
 * post, a person approves it. With `editing` the same form, filled with that
 * series, saves the changes through `update` instead: they apply from the next
 * run, and posts already written keep what they are.
 */
export const AiSeriesForm = ({
  editing = null,
  onEditDone,
  readOnly,
  timezone,
  workspaceId,
}: {
  /** The series being edited; `null` makes a new one. */
  editing?: z.infer<typeof aiSeriesResource> | null
  /** Leaves editing (after a save, or on Cancel). */
  onEditDone?: () => void
  readOnly: boolean
  /** The zone the times are read in (the workspace's, or the edited series'). */
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const errorMessage = usePostsAiErrorMessage()
  const destinations = usePublishDestinations(workspaceId)
  const status = useQuery(
    orpc.socialPostsAiAPIs.privateGetStatusAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  const create = useCreateAiSeries()
  const update = useUpdateAiSeries()
  // One key per submission, kept while the same series is sent again, so an
  // answer lost after the server made it never makes (and pays for) a second.
  const attempt = useRef<{ key: string; signature: string } | null>(null)
  const initial = editing ? formOfSeries(editing) : DEFAULT_AI_SERIES_FORM
  const [form, setForm] = useState<AiSeriesFormState>(initial)
  const [datesOpen, setDatesOpen] = useState(false)
  // Saving resets to a clean form, so "unsaved" means "changed and not saved".
  const { dialog: leaveGuardDialog } = useLeaveGuard(
    JSON.stringify(form) !== JSON.stringify(initial),
  )

  if (destinations.isError || status.isError) {
    return (
      <LoadError
        onRetry={() => {
          destinations.refetch()
          status.refetch()
        }}
      />
    )
  }
  if (!(destinations.data && status.data)) {
    return (
      <div aria-busy className="space-y-3">
        <Skeleton className="h-11 w-2/3 rounded-full" />
        <Skeleton className="h-11 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    )
  }

  const groups = destinations.data.items
  const canWrite = status.data.ai.canWrite
  const problem = problemOfForm(form)
  const saving = editing ? update : create
  const busy = saving.isPending
  const locked = readOnly || busy
  const cost = seriesAiCost(form)
  const set = (change: Partial<AiSeriesFormState>) => {
    saving.reset()
    setForm((current) => ({ ...current, ...change }))
  }

  const saveChanges = (series: NonNullable<typeof editing>) =>
    update.mutate(
      {
        destinations: form.destinationIds,
        id: series.id,
        language: form.language,
        schedule: scheduleOfForm(form),
        topic: form.topic.trim(),
        workspaceId,
      },
      {
        onSuccess: () => {
          toast.success(t("socialPostsAi.series.saved"))
          onEditDone?.()
        },
      },
    )

  const turnOn = () => {
    if (editing) {
      saveChanges(editing)
      return
    }
    const request = {
      destinations: form.destinationIds,
      language: form.language ?? undefined,
      schedule: scheduleOfForm(form),
      timezone,
      topic: form.topic.trim(),
      workspaceId,
    }
    const signature = JSON.stringify(request)
    if (attempt.current?.signature !== signature) {
      attempt.current = { key: crypto.randomUUID(), signature }
    }
    create.mutate(
      { ...request, idempotencyKey: attempt.current.key },
      {
        onSuccess: (result) => {
          attempt.current = null
          setForm(DEFAULT_AI_SERIES_FORM)
          const first = result.nextRuns[0]
          toast.success(
            first
              ? t("socialPostsAi.series.created", {
                  date: format.dateTime(new Date(first), {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: timezone,
                  }),
                })
              : t("socialPostsAi.series.turnOn"),
          )
        },
      },
    )
  }

  const failureCode = saving.isError ? errorCodeOf(saving.error) : ""
  const knownFailure = Object.hasOwn(SERIES_ERRORS, failureCode)
    ? SERIES_ERRORS[failureCode as keyof typeof SERIES_ERRORS]
    : null
  let createError: string | null = null
  if (saving.isError) {
    createError = knownFailure ? t(knownFailure) : errorMessage(failureCode)
  }

  return (
    <div className="space-y-4">
      {leaveGuardDialog}
      {editing ? (
        <h2 className="font-semibold text-base">
          {t("socialPostsAi.series.editTitle", { topic: editing.topic })}
        </h2>
      ) : null}
      <section aria-label={t("socialPostsAi.series.publishTo")}>
        <DestinationPicker
          disabled={locked}
          groups={groups}
          onToggle={(id) =>
            set({ destinationIds: toggled(form.destinationIds, id) })
          }
          scrollRows
          selectedIds={new Set(form.destinationIds)}
          workspaceId={workspaceId}
        />
      </section>

      <PostLanguageChips
        destinationId={form.destinationIds[0]}
        disabled={locked}
        onChange={(language) => set({ language })}
        value={form.language}
        workspaceId={workspaceId}
      />

      <section>
        <label className={cn(groupLabel, "block")} htmlFor="ai-series-topic">
          {t("socialPostsAi.series.topicLabel")}
        </label>
        <Input
          className="bg-card"
          disabled={locked}
          id="ai-series-topic"
          maxLength={AI_SERIES_TOPIC_MAX_LENGTH}
          onChange={(event) => set({ topic: event.target.value })}
          placeholder={t("socialPostsAi.series.topicPlaceholder")}
          value={form.topic}
        />
        <ul className="mt-2 flex flex-wrap gap-2">
          {IDEAS.map((key) => (
            <li key={key}>
              <button
                className={cn(
                  chip,
                  "border-dashed bg-card text-muted-foreground hover:text-foreground",
                )}
                disabled={locked}
                onClick={() => set({ topic: t(key) })}
                type="button"
              >
                {t(key)}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className={groupLabel}>{t("socialPostsAi.series.whenLabel")}</h2>
        <div className="flex flex-wrap gap-2">
          {KINDS.map(({ kind, label }) => (
            <button
              aria-pressed={form.kind === kind}
              className={cn(chip, form.kind === kind ? chipOn : "bg-card")}
              disabled={locked}
              key={kind}
              onClick={() => set({ kind })}
              type="button"
            >
              {t(label)}
            </button>
          ))}
        </div>

        {form.kind === "weekdays" ? (
          <fieldset className="mt-2 flex min-w-0 flex-wrap gap-1.5">
            <legend className="sr-only">
              {t("socialPostsAi.series.weekdaysLabel")}
            </legend>
            {WEEK_ORDER.map((day) => (
              <button
                aria-pressed={form.weekdays.includes(day)}
                className={cn(
                  chip,
                  "shrink-0 whitespace-nowrap px-2.5",
                  form.weekdays.includes(day) ? chipOn : "bg-card",
                )}
                disabled={locked}
                key={day}
                onClick={() => set({ weekdays: toggled(form.weekdays, day) })}
                type="button"
              >
                {weekdayLabel(format, day)}
              </button>
            ))}
          </fieldset>
        ) : null}

        {form.kind === "dates" ? (
          <div className="mt-2 flex flex-col gap-2">
            <Popover onOpenChange={setDatesOpen} open={datesOpen}>
              <PopoverTrigger
                render={
                  <Button
                    className="w-fit"
                    disabled={locked}
                    size="sm"
                    type="button"
                    variant="outline"
                  />
                }
              >
                <CalendarPlusIcon aria-hidden />
                {t("socialPostsAi.series.datesPick")}
              </PopoverTrigger>
              <PopoverContent align="start" className="w-auto p-0">
                <Calendar
                  disabled={{
                    before: toPickerDate(todayIn(timezone, new Date())),
                  }}
                  max={AI_SERIES_MAX_DATES}
                  mode="multiple"
                  onSelect={(dates) =>
                    set({ dates: (dates ?? []).map(toLocalDateString).sort() })
                  }
                  selected={form.dates.map(toPickerDate)}
                />
              </PopoverContent>
            </Popover>
            {form.dates.length > 0 ? (
              <>
                <ul className="flex flex-wrap gap-1.5">
                  {form.dates.map((date) => {
                    const label = formatLocalDate(format, date)
                    return (
                      <li key={date}>
                        <Badge
                          className="min-h-8 gap-1 ps-2.5 pe-1"
                          variant="outline"
                        >
                          <bdi>{label}</bdi>
                          <button
                            aria-label={t("socialPostsAi.series.datesRemove", {
                              date: label,
                            })}
                            className="flex size-6 items-center justify-center rounded-sm hover:bg-accent"
                            disabled={locked}
                            onClick={() =>
                              set({
                                dates: form.dates.filter(
                                  (entry) => entry !== date,
                                ),
                              })
                            }
                            type="button"
                          >
                            <XIcon aria-hidden className="size-3.5" />
                          </button>
                        </Badge>
                      </li>
                    )
                  })}
                </ul>
                <p className="text-muted-foreground text-xs">
                  {t("socialPostsAi.series.datesCount", {
                    count: form.dates.length,
                    max: AI_SERIES_MAX_DATES,
                  })}
                </p>
              </>
            ) : null}
          </div>
        ) : null}

        <div className="mt-2 flex flex-wrap items-center gap-3">
          <label className={cn(chip, "gap-2 bg-card")}>
            <span>{t("socialPostsAi.series.timeLabel")}</span>
            <input
              className="bg-transparent outline-none"
              disabled={locked}
              onChange={(event) => set({ time: event.target.value })}
              required
              type="time"
              value={form.time}
            />
          </label>
          <p className="text-muted-foreground text-xs">
            {t("socialPostsAi.series.timeNote", { timezone })}
          </p>
        </div>
      </section>

      <section className="space-y-1 rounded-xl border bg-card px-3.5 py-3">
        <h2 className="font-semibold text-sm">
          {t("socialPostsAi.series.imageTitle")}
        </h2>
        <p className="text-muted-foreground text-xs">
          {t("socialPostsAi.series.imageNote")}
        </p>
        <AiInUseLine task="image" workspaceId={workspaceId} />
      </section>

      <p className="rounded-xl bg-primary/10 px-3.5 py-3 text-[13px] leading-snug">
        {t("socialPostsAi.series.leadNote")}
      </p>
      {cost.count > 0 ? (
        <p className="text-[13px] text-muted-foreground">
          {cost.per === "month"
            ? t("socialPostsAi.series.cost", { count: cost.count })
            : t("socialPostsAi.series.costTotal", { count: cost.count })}
        </p>
      ) : null}

      {canWrite ? null : (
        <NeedsInputNote
          trailing={
            <Link
              className="min-h-11 content-center font-semibold underline"
              href={integrationsPath(workspaceId)}
            >
              {t("socialPostsAi.prompt.connectAi")}
            </Link>
          }
        >
          {t("socialPostsAi.series.noAi")}
        </NeedsInputNote>
      )}
      {createError ? (
        <p className="text-destructive text-sm" role="alert">
          {createError}
        </p>
      ) : null}

      <footer className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 border-t bg-background py-3">
        {problem !== null && canWrite ? (
          <p
            className="me-auto text-muted-foreground text-xs"
            id="ai-series-reason"
          >
            {t(REASONS[problem])}
          </p>
        ) : null}
        {editing ? (
          <Button
            disabled={busy}
            onClick={onEditDone}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("socialPostsAi.series.cancelEdit")}
          </Button>
        ) : null}
        <Button
          aria-describedby={problem === null ? undefined : "ai-series-reason"}
          disabled={locked || !canWrite || problem !== null}
          onClick={turnOn}
          size="sm"
          type="button"
        >
          {busy ? <Loader2Icon aria-hidden className="animate-spin" /> : null}
          {editing
            ? t("socialPostsAi.series.saveChanges")
            : t("socialPostsAi.series.turnOn")}
        </Button>
      </footer>
    </div>
  )
}
