"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { DateTimePicker } from "@chatbotx.io/ui/components/ui/date-picker"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useFormatter, useTimeZone, useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import {
  instantToWallClock,
  wallClockToInstant,
} from "@/components/calendar/calendar-grid"
import { useTimeSuggestions } from "../../hooks/use-time-suggestions"
import { type GuidedTime, usableTime } from "../../lib/guided-flow-state"
import { ChoiceCard } from "../choice-card"
import { SelfServeButton } from "../self-serve-button"
import { formatSuggestedTime } from "../time-suggestion-chips"
import { GuidedScreen, GuidedTitle } from "./guided-screen"

const SKELETONS = [0, 1, 2]
const PICKER_FORMAT = "yyyy-MM-dd HH:mm"

export const StepTime = ({
  destinationId,
  header,
  onChange,
  onNext,
  time,
  workspaceId,
}: {
  destinationId: string | undefined
  header: React.ReactNode
  onChange: (time: GuidedTime) => void
  onNext: () => void
  time: GuidedTime
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const timezone = useTimeZone() ?? "UTC"
  const [picking, setPicking] = useState(false)
  const suggestions = useTimeSuggestions(workspaceId, destinationId)
  const options = suggestions.data?.suggestions ?? []
  const first = options[0]
  const usable = usableTime(time)
  // The first suggestion is chosen until the seller picks something else; a
  // chosen time that has since passed counts as not chosen.
  useEffect(() => {
    if (usable === null && first) {
      onChange({ at: first.at })
    }
  }, [first, onChange, usable])
  useEffect(() => {
    if (usable === null && time !== null) {
      onChange(null)
    }
  }, [onChange, time, usable])

  const chosenAt =
    typeof usable === "object" && usable !== null ? usable.at : null
  const isCustom =
    chosenAt !== null && !options.some((option) => option.at === chosenAt)

  return (
    <GuidedScreen
      footer={
        <Button onClick={onNext} type="button">
          {t("socialPostsAi.guided.step4.next")}
        </Button>
      }
      header={header}
    >
      <GuidedTitle title={t("socialPostsAi.guided.step4.title")} />
      {suggestions.isPending && destinationId ? (
        <div aria-busy className="space-y-3">
          {SKELETONS.map((key) => (
            <Skeleton className="h-[76px] w-full rounded-xl" key={key} />
          ))}
        </div>
      ) : null}
      {suggestions.isError ? (
        <p
          className="flex flex-wrap items-center gap-2 text-destructive text-sm"
          role="alert"
        >
          {t("socialPostsAi.guided.step4.error")}
          <Button
            onClick={() => suggestions.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("composer.retry")}
          </Button>
        </p>
      ) : null}
      {options.map((option) => (
        <ChoiceCard
          description={t(
            option.basis === "general"
              ? "socialPostsAi.guided.step4.reasonGeneral"
              : `socialPostsAi.guided.step4.reason.${option.reason}`,
          )}
          key={option.at}
          onSelect={() => onChange({ at: option.at })}
          selected={chosenAt === option.at}
          title={formatSuggestedTime(format, new Date(option.at), timezone)}
        />
      ))}
      {isCustom && chosenAt ? (
        <ChoiceCard
          onSelect={() => setPicking(true)}
          selected
          title={formatSuggestedTime(format, new Date(chosenAt), timezone)}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <SelfServeButton
          aria-pressed={usable === "now"}
          onClick={() => onChange("now")}
        >
          {t("socialPostsAi.guided.step4.now")}
        </SelfServeButton>
        <SelfServeButton
          aria-pressed={isCustom}
          onClick={() => setPicking(true)}
        >
          {t("socialPostsAi.guided.step4.pick")}
        </SelfServeButton>
        <SelfServeButton
          aria-pressed={usable === "unscheduled"}
          onClick={() => onChange("unscheduled")}
        >
          {t("socialPostsAi.guided.step4.later")}
        </SelfServeButton>
      </div>
      {picking ? (
        <div className="flex flex-wrap items-center gap-2">
          <DateTimePicker
            disabled={{ before: new Date() }}
            displayFormat={{ hour24: PICKER_FORMAT }}
            granularity="minute"
            onChange={(value) => {
              if (value) {
                onChange({
                  at: wallClockToInstant(value, timezone).toISOString(),
                })
                setPicking(false)
              }
            }}
            placeholder={t("composer.pickTime")}
            value={
              chosenAt
                ? instantToWallClock(new Date(chosenAt), timezone)
                : undefined
            }
          />
          <span className="text-muted-foreground text-xs">{timezone}</span>
        </div>
      ) : null}
    </GuidedScreen>
  )
}
