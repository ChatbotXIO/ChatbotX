"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import {
  PLAN_DAYS,
  PLAN_MAX_POSTS_PER_WEEK,
  PLAN_MIN_POSTS_PER_WEEK,
  type PlanDays,
} from "@chatbotx.io/utils/posting-slots"
import { localDateOf } from "@chatbotx.io/utils/recurrence"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId } from "react"
import { DestinationPicker } from "@/features/social-posts/components/destination-picker"
import type { PublishDestinationGroup } from "@/features/social-posts/lib/publish-destination-options"
import { SEGMENT_SELECTED } from "@/features/social-posts/lib/segment-styles"
import { PostLanguageChips } from "./post-language-chips"

const PER_WEEK_OPTIONS = Array.from(
  { length: PLAN_MAX_POSTS_PER_WEEK - PLAN_MIN_POSTS_PER_WEEK + 1 },
  (_, index) => PLAN_MIN_POSTS_PER_WEEK + index,
)

/**
 * Where to, how long, how often and from when, in one card, and the one button that makes the plan (a paid AI call, only when pressed).
 */
export const PlanForm = ({
  days,
  destinationIds,
  disabled,
  groups,
  language,
  onCreate,
  onDaysChange,
  onDestinationToggle,
  onLanguageChange,
  onPerWeekChange,
  onStartDateChange,
  pending,
  perWeek,
  startDate,
  timezone,
  workspaceId,
}: {
  days: PlanDays
  /** The pages the plan is for, in order: the first one's schedule and language count. */
  destinationIds: readonly string[]
  disabled: boolean
  groups: PublishDestinationGroup[]
  /** The language the plan's posts are written in; `null`: each page's own. */
  language: string | null
  onCreate: () => void
  onDaysChange: (days: PlanDays) => void
  onDestinationToggle: (id: string) => void
  onLanguageChange: (language: string | null) => void
  onPerWeekChange: (perWeek: number) => void
  /** `""` is "now": today's remaining posting times count. */
  onStartDateChange: (startDate: string) => void
  pending: boolean
  perWeek: number
  startDate: string
  /** The earliest start date is today in this zone. */
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi")
  const ids = useId()
  const locked = disabled || pending
  const noPage = destinationIds.length === 0
  const rangeLabel = (option: PlanDays) =>
    t(option === 7 ? "plan.range.week" : "plan.range.month")
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <DestinationPicker
        disabled={locked}
        groups={groups}
        onToggle={onDestinationToggle}
        scrollRows
        selectedIds={new Set(destinationIds)}
        workspaceId={workspaceId}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-2">
          <Label id={`${ids}-days`}>{t("plan.daysLabel")}</Label>
          <ToggleGroup
            aria-labelledby={`${ids}-days`}
            className="w-full"
            disabled={locked}
            onValueChange={(values) => {
              const next = PLAN_DAYS.find(
                (option) => String(option) === values[0],
              )
              if (next !== undefined && next !== days) {
                onDaysChange(next)
              }
            }}
            size="sm"
            value={[String(days)]}
            variant="outline"
          >
            {PLAN_DAYS.map((option) => (
              <ToggleGroupItem
                className={SEGMENT_SELECTED}
                key={option}
                value={String(option)}
              >
                {rangeLabel(option)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="space-y-2">
          <Label id={`${ids}-per-week`}>{t("plan.perWeekLabel")}</Label>
          <Select
            disabled={locked}
            items={PER_WEEK_OPTIONS.map((count) => ({
              label: t("plan.perWeek", { count }),
              value: String(count),
            }))}
            onValueChange={(value) => onPerWeekChange(Number(value))}
            value={String(perWeek)}
          >
            <SelectTrigger
              aria-labelledby={`${ids}-per-week`}
              className="w-full"
              size="sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="min-w-(--anchor-width)">
              {PER_WEEK_OPTIONS.map((count) => (
                <SelectItem key={count} value={String(count)}>
                  {t("plan.perWeek", { count })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${ids}-start`}>{t("plan.startDate")}</Label>
          <Input
            className="h-8"
            disabled={locked}
            id={`${ids}-start`}
            min={localDateOf(new Date(), timezone)}
            onChange={(event) => onStartDateChange(event.target.value)}
            type="date"
            value={startDate}
          />
        </div>
      </div>
      <PostLanguageChips
        destinationId={destinationIds[0]}
        disabled={locked}
        onChange={onLanguageChange}
        value={language}
        workspaceId={workspaceId}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={locked || noPage}
          onClick={onCreate}
          size="sm"
          type="button"
        >
          {pending ? (
            <Loader2Icon aria-hidden className="animate-spin" />
          ) : null}
          {t("plan.create")}
        </Button>
        {pending ? (
          <p className="text-[13px] text-muted-foreground" role="status">
            {t("plan.creating")}
          </p>
        ) : null}
        {noPage ? (
          <p className="text-[13px] text-muted-foreground">
            {t("series.reason.destination")}
          </p>
        ) : null}
      </div>
    </section>
  )
}
