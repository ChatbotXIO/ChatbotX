"use client"

import type { ConversionEventItem } from "@chatbotx.io/business"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import {
  eventFailureLabel,
  eventStatusDotClass,
  eventStatusLabel,
} from "../lib/event-display"

type EventStatusProps = {
  event: Pick<ConversionEventItem, "platform" | "status" | "failure">
  /** The plain reason under the status (the drawer words it in its own block). */
  showReason?: boolean
}

/** The status of an event as a seller reads it: Sent · Sending · Failed · Skipped, with the one-line reason. */
export function EventStatus({ event, showReason = true }: EventStatusProps) {
  const t = useTranslations()
  const reason = showReason ? eventFailureLabel(t, event) : null
  return (
    <div className="flex flex-col items-start gap-0.5">
      <span className="flex items-center gap-2 text-sm">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full",
            eventStatusDotClass[event.status],
          )}
        />
        {eventStatusLabel(t, event)}
      </span>
      {reason ? (
        <span className="text-muted-foreground text-xs">{reason}</span>
      ) : null}
    </div>
  )
}
