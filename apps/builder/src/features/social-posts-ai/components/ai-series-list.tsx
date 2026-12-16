"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { languageDisplayName } from "@chatbotx.io/utils/post-language"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { toast } from "sonner"
import type { z } from "zod"
import { RemoveDialog } from "@/features/social-posts/components/remove-dialog"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import { flattenDestinations } from "@/features/social-posts/lib/publish-destination-options"
import { postActionErrorMessage } from "@/features/social-posts/lib/quota-message"
import type { aiSeriesResource } from "@/features/social-posts/schema"
import {
  useAiSeriesList,
  useEndAiSeries,
  usePauseAiSeries,
  useResumeAiSeries,
} from "../hooks/use-ai-series"
import { weekdayLabel, weekOrder } from "../lib/ai-series-form"
import { LoadError } from "./load-error"

type AiSeriesDto = z.infer<typeof aiSeriesResource>

const STATE_KEYS = {
  active: "socialPostsAi.series.list.state.active",
  ended: "socialPostsAi.series.list.state.ended",
  paused: "socialPostsAi.series.list.state.paused",
} as const satisfies Record<AiSeriesDto["state"], string>

const SeriesCard = ({
  destinationNames,
  onEdit,
  readOnly,
  series,
  workspaceId,
}: {
  destinationNames: string[]
  onEdit: (series: AiSeriesDto) => void
  readOnly: boolean
  series: AiSeriesDto
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const locale = useLocale()
  const pause = usePauseAiSeries()
  const resume = useResumeAiSeries()
  const end = useEndAiSeries()
  const onError = (error: Error) =>
    toast.error(postActionErrorMessage(error, t))
  const busy = pause.isPending || resume.isPending || end.isPending
  const time = series.schedule.time
  const { schedule } = series
  const summary = (() => {
    if (schedule.kind === "daily") {
      return t("socialPostsAi.series.list.daily", { time })
    }
    if (schedule.kind === "weekdays") {
      const days = [...schedule.weekdays]
        .sort((a, b) => weekOrder(a) - weekOrder(b))
        .map((day) => weekdayLabel(format, day))
        .join(", ")
      return t("socialPostsAi.series.list.weekdays", { days, time })
    }
    return t("socialPostsAi.series.list.dates", {
      count: schedule.dates.length,
      time,
    })
  })()
  const next = series.nextRunAt
    ? format.dateTime(series.nextRunAt, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: series.timezone,
      })
    : null

  return (
    <li className="space-y-2 rounded-xl border bg-card px-3.5 py-3">
      <div className="min-w-0">
        <p className="font-semibold text-[15px] leading-snug">{series.topic}</p>
        <p className="text-muted-foreground text-xs">
          {t(STATE_KEYS[series.state])} · {summary}
          {series.language
            ? ` · ${languageDisplayName(series.language, locale)}`
            : null}
        </p>
        {destinationNames.length > 0 ? (
          <p className="text-muted-foreground text-xs">
            {destinationNames.join(", ")}
          </p>
        ) : null}
        {next && series.state === "active" ? (
          <p className="font-semibold text-primary text-xs">
            {t("socialPostsAi.series.list.next", { date: next })}
          </p>
        ) : null}
      </div>
      {series.state === "ended" ? null : (
        <div className="flex flex-wrap gap-2">
          {series.state === "active" ? (
            // Pausing loses nothing (resume starts it again): no question.
            <Button
              className="pointer-coarse:min-h-11"
              disabled={busy}
              onClick={() =>
                pause.mutate({ id: series.id, workspaceId }, { onError })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {pause.isPending ? (
                <Loader2Icon aria-hidden className="animate-spin" />
              ) : null}
              {t("socialPostsAi.series.list.pause")}
            </Button>
          ) : (
            <Button
              className="pointer-coarse:min-h-11"
              disabled={busy || readOnly}
              onClick={() =>
                resume.mutate({ id: series.id, workspaceId }, { onError })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {resume.isPending ? (
                <Loader2Icon aria-hidden className="animate-spin" />
              ) : null}
              {t("socialPostsAi.series.list.resume")}
            </Button>
          )}
          <Button
            className="pointer-coarse:min-h-11"
            disabled={busy || readOnly}
            onClick={() => onEdit(series)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("socialPostsAi.series.list.edit")}
          </Button>
          <RemoveDialog
            busy={busy}
            confirmLabel={t("socialPostsAi.series.list.endConfirm")}
            description={t("socialPostsAi.series.list.endDescription")}
            onConfirm={() =>
              end.mutate({ id: series.id, workspaceId }, { onError })
            }
            title={t("socialPostsAi.series.list.endTitle")}
            triggerClassName="pointer-coarse:min-h-11"
            triggerLabel={t("socialPostsAi.series.list.end")}
          />
        </div>
      )}
    </li>
  )
}

/**
 * The workspace's AI series with their pause, resume, edit and end buttons.
 * Edit opens the same form, filled (`onEdit`). Pausing
 * does not ask; ending does (it cannot be undone). Renders only a skeleton
 * while loading and nothing when there is no series.
 */
export const AiSeriesList = ({
  onEdit,
  readOnly,
  workspaceId,
}: {
  onEdit: (series: AiSeriesDto) => void
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const series = useAiSeriesList(workspaceId)
  const destinations = usePublishDestinations(workspaceId)
  const names = new Map(
    flattenDestinations(destinations.data?.items ?? []).map((destination) => [
      destination.id,
      destination.name,
    ]),
  )

  if (series.isError) {
    return <LoadError onRetry={() => series.refetch()} />
  }
  if (!series.data) {
    return (
      <div aria-busy className="space-y-2">
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    )
  }
  const items = series.data.pages.flatMap((page) => page.items)
  if (items.length === 0) {
    return null
  }

  return (
    <section aria-labelledby="ai-series-list-title" className="space-y-2">
      <h2
        className="font-semibold text-muted-foreground text-xs uppercase tracking-wider"
        id="ai-series-list-title"
      >
        {t("socialPostsAi.series.list.title")}
      </h2>
      <ul className="space-y-2">
        {items.map((item) => (
          <SeriesCard
            destinationNames={item.destinationIds.flatMap((id) => {
              const name = names.get(id)
              return name ? [name] : []
            })}
            key={item.id}
            onEdit={onEdit}
            readOnly={readOnly}
            series={item}
            workspaceId={workspaceId}
          />
        ))}
      </ul>
      {series.hasNextPage ? (
        <Button
          className="min-h-8 pointer-coarse:min-h-11 w-full font-semibold text-primary"
          disabled={series.isFetchingNextPage}
          onClick={() => series.fetchNextPage()}
          type="button"
          variant="ghost"
        >
          {t("socialPostsAi.approval.loadMore")}
        </Button>
      ) : null}
    </section>
  )
}
