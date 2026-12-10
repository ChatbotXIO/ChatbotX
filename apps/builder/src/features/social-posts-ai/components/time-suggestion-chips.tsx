"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import { useTimeSuggestions } from "../hooks/use-time-suggestions"

const DEFAULT_LIMIT = 3
const CHIP =
  "min-h-11 cursor-pointer rounded-full px-3 font-semibold text-[13px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
const CHIP_SELECTED = "border-primary bg-primary/10 text-primary"

/**
 * "Posting time": suggested times for the first destination. Choosing one only
 * sets the composer's time; nothing is scheduled until the seller presses the
 * button. Any other time is picked with the schedule control.
 */
export const TimeSuggestionChips = ({
  autoPick,
  destinationId,
  disabled,
  limit = DEFAULT_LIMIT,
  onPick,
  onPickOwn,
  scheduleInstant,
  timezone,
  workspaceId,
}: {
  /** Choose the first time while none is chosen (a post written from one sentence). */
  autoPick: boolean
  destinationId: string | undefined
  disabled: boolean
  /** How many suggested times to show. */
  limit?: number
  onPick: (instant: Date) => void
  /** Adds "Pick my own", which hands over to the composer's own time picker. */
  onPickOwn?: () => void
  /** The time the composer has now, or `undefined` when none. */
  scheduleInstant: Date | undefined
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const suggestions = useTimeSuggestions(workspaceId, destinationId)
  const times = (suggestions.data?.suggestions ?? [])
    .slice(0, limit)
    .map((item) => new Date(item.at))
  const hadTime = useRef(scheduleInstant !== undefined)
  const first = times[0]
  useEffect(() => {
    if (autoPick && !hadTime.current && first) {
      hadTime.current = true
      onPick(first)
    }
  }, [autoPick, first, onPick])

  if (times.length === 0) {
    return null
  }
  const isOwn =
    scheduleInstant !== undefined &&
    !times.some((time) => time.getTime() === scheduleInstant.getTime())
  return (
    <section className="space-y-2 rounded-xl border bg-card px-3.5 py-3">
      <h2 className="font-semibold text-sm">
        {t("socialPostsAi.draft.postingTime")}
      </h2>
      <div className="flex flex-wrap gap-2">
        {times.map((time) => {
          const isSelected = scheduleInstant?.getTime() === time.getTime()
          return (
            <button
              aria-pressed={isSelected}
              className={cn(
                CHIP,
                "border",
                isSelected
                  ? CHIP_SELECTED
                  : "bg-card text-foreground hover:bg-muted",
              )}
              data-time-chip
              disabled={disabled}
              key={time.toISOString()}
              onClick={() => onPick(time)}
              type="button"
            >
              {formatSuggestedTime(format, time, timezone)}
            </button>
          )
        })}
        {onPickOwn ? (
          <button
            aria-pressed={isOwn}
            className={cn(
              CHIP,
              "border border-muted-foreground/60 border-dashed hover:bg-muted",
              isOwn && `border-solid ${CHIP_SELECTED}`,
            )}
            disabled={disabled}
            onClick={onPickOwn}
            type="button"
          >
            {t("socialPostsAi.draft.pickOwnTime")}
          </button>
        ) : null}
      </div>
    </section>
  )
}

/** A time as the weekday, date and clock in the workspace's zone: "Sat, 12/6, 7:30 PM". */
export const formatSuggestedTime = (
  format: ReturnType<typeof useFormatter>,
  time: Date,
  timezone: string,
): string =>
  format.dateTime(time, {
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    month: "numeric",
    timeZone: timezone,
    weekday: "short",
  })
