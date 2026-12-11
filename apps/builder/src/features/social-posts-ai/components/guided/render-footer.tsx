"use client"

import { useTranslations } from "next-intl"
import { AiChip } from "../ai-chip"

/**
 * The paid button that makes a video or a carousel, with why it waits: another
 * paid job is running (one at a time), or what a slide or scene still needs.
 */
export const RenderFooter = ({
  busy,
  disabled,
  label,
  note,
  onClick,
  otherBusy,
}: {
  /** This job is being made. */
  busy: boolean
  /** The button cannot be pressed now (this job or another is running, or the input is not valid). */
  disabled: boolean
  label: string
  /** What the button costs or still needs, in a few words. */
  note?: string
  onClick: () => void
  /** Another paid image or video is being made. */
  otherBusy: boolean
}) => {
  const t = useTranslations()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <AiChip disabled={disabled} icon onClick={onClick}>
        {label}
      </AiChip>
      {otherBusy && !busy ? (
        <span className="text-muted-foreground text-xs">
          {t("socialPostsAi.media.waitsForOther")}
        </span>
      ) : null}
      {note ? (
        <span className="text-muted-foreground text-xs">{note}</span>
      ) : null}
    </div>
  )
}
