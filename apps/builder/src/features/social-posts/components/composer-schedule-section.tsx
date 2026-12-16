"use client"

import type { DateTimePickerRef } from "@chatbotx.io/ui/components/ui/date-picker"
import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
import { useTranslations } from "next-intl"
import type { Ref } from "react"
import type { DestinationFreeSlots } from "../hooks/use-free-slots"
import type { ComposerPost } from "../lib/composer-state"
import {
  QueuePreview,
  type ScheduleMode,
  ScheduleModeToggle,
} from "./queue-control"
import { isRepeatValid, RepeatControl } from "./repeat-control"
import { ScheduleControl } from "./schedule-control"
import { SettingBlock, SettingList } from "./setting-row"

/** Repeat rule and one-off schedule: a repeating post is a template and is never scheduled itself. */
export const ComposerScheduleSection = ({
  awaitingApproval = false,
  disabled,
  destinationNames,
  freeSlots,
  isTooSoon,
  mode,
  onModeChange,
  onRepeatChange,
  onScheduleChange,
  pickerRef,
  repeat,
  scheduleAt,
  socialPost,
  timezone,
  workspaceId,
}: {
  /** A post waiting for a person: only its time is edited; repeating and queueing would schedule it, which only "Approve" may. */
  awaitingApproval?: boolean
  disabled: boolean
  /** The selected destinations' names by id, for the queue preview. */
  destinationNames: ReadonlyMap<string, string>
  freeSlots: readonly DestinationFreeSlots[]
  isTooSoon: boolean
  mode: ScheduleMode
  onModeChange: (mode: ScheduleMode) => void
  onRepeatChange: (repeat: RecurrenceRule | null) => void
  onScheduleChange: (value: Date | undefined) => void
  pickerRef?: Ref<Partial<DateTimePickerRef>>
  repeat: RecurrenceRule | null
  scheduleAt: Date | undefined
  socialPost: ComposerPost | undefined
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations()

  return (
    <SettingList>
      {repeat ? null : (
        <SettingBlock>
          {awaitingApproval ? null : (
            <ScheduleModeToggle
              disabled={disabled}
              mode={mode}
              onChange={onModeChange}
            />
          )}
          {mode === "time" || awaitingApproval ? (
            <ScheduleControl
              disabled={disabled}
              isTooSoon={isTooSoon}
              onChange={onScheduleChange}
              pickerRef={pickerRef}
              timezone={timezone}
              value={scheduleAt}
            />
          ) : (
            <QueuePreview
              mode={mode}
              names={destinationNames}
              slots={freeSlots}
              workspaceId={workspaceId}
            />
          )}
        </SettingBlock>
      )}
      {awaitingApproval || socialPost?.parentSocialPostId ? null : (
        <RepeatControl
          disabled={disabled}
          onChange={onRepeatChange}
          repeat={repeat}
          series={socialPost?.recurrence}
          socialPostId={socialPost?.id}
          timezone={timezone}
          workspaceId={workspaceId}
        />
      )}
      {repeat ? (
        <SettingBlock>
          <p className="text-muted-foreground text-sm">
            {t("composer.repeatScheduleOff")}
          </p>
          {isRepeatValid(repeat) ? null : (
            <p className="text-destructive text-sm" role="alert">
              {t("composer.repeatInvalid")}
            </p>
          )}
        </SettingBlock>
      ) : null}
    </SettingList>
  )
}
