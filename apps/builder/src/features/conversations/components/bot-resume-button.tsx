"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { BotIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useReducer, useState } from "react"
import type { ConversationResource } from "../schema/resource"
import { botResumeCountdown, isConversationActive } from "../utils/bot-state"

const COUNTDOWN_REFRESH_MS = 60 * 1000

/**
 * The inbox header's "turn the bot back on" icon, shown while the bot is
 * paused. Its tooltip says when the bot resumes (the countdown refreshes once
 * a minute, only while the tooltip is open). The thread pane re-renders it
 * when the pause ends (`useRerenderAtBotResume`).
 */
export function BotResumeButton({
  conversation,
  disabled,
  onResume,
}: {
  conversation: Pick<ConversationResource, "botEnabled" | "botResumeAt">
  disabled: boolean
  onResume: () => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const [isTooltipOpen, setIsTooltipOpen] = useState(false)
  // Bumped every minute while the tooltip is open, to refresh the countdown.
  const [, refresh] = useReducer((count: number) => count + 1, 0)

  const resumeAt = conversation.botResumeAt
    ? new Date(conversation.botResumeAt).getTime()
    : null

  useEffect(() => {
    if (!isTooltipOpen) {
      return
    }
    const interval = setInterval(refresh, COUNTDOWN_REFRESH_MS)
    return () => clearInterval(interval)
  }, [isTooltipOpen])

  if (isConversationActive(conversation)) {
    return null
  }

  const now = Date.now()
  const label = (() => {
    if (resumeAt === null) {
      return t("botPauseDuration.pausedIndefinitely")
    }
    const duration = botResumeCountdown(resumeAt - now)
      .map((part) => t(`messages.timeAgo.${part.unit}`, { count: part.count }))
      .join(" ")
    // Compare days in the formatter's time zone (the user's), not the browser's.
    const dayOf = (time: number) =>
      format.dateTime(new Date(time), { dateStyle: "short" })
    const isSameDay = dayOf(resumeAt) === dayOf(now)
    const time = format.dateTime(
      new Date(resumeAt),
      isSameDay
        ? { timeStyle: "short" }
        : { dateStyle: "medium", timeStyle: "short" },
    )
    return t("botPauseDuration.resumesIn", { duration, time })
  })()

  return (
    <Tooltip onOpenChange={setIsTooltipOpen} open={isTooltipOpen}>
      <TooltipTrigger
        render={
          <Button
            aria-label={t("actions.transferConversationToBot")}
            disabled={disabled}
            onClick={onResume}
            variant="ghost"
          >
            <BotIcon />
          </Button>
        }
      />
      <TooltipContent>
        <div className="flex flex-col">
          <p>{label}</p>
          <p className="text-xs opacity-80">
            {t("actions.transferConversationToBot")}
          </p>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
