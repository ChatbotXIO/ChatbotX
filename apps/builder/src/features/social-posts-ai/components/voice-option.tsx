"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { PlayIcon } from "lucide-react"
import { useTranslations } from "next-intl"

/** The preview being heard: a new one stops it, so voices never talk over each other. */
let playing: HTMLAudioElement | null = null

const play = (src: string) => {
  playing?.pause()
  playing = new Audio(src)
  // A refused play (no sound allowed, file gone) is not an error to show.
  playing.play().catch(() => undefined)
}

/**
 * One voice as a pill with a play button next to it (when it has a preview to
 * hear). Choosing only reports it; the screen saves it.
 */
export const VoiceOption = ({
  disabled,
  label,
  onPick,
  previewSrc,
  selected,
}: {
  disabled: boolean
  label: string
  onPick: () => void
  /** Where the short sample is played from, or none (no play button). */
  previewSrc: string | null
  selected: boolean
}) => {
  const t = useTranslations("socialPostsAi.video")
  return (
    <li className="flex items-center">
      <button
        aria-pressed={selected}
        className={cn(
          "flex min-h-11 items-center rounded-full border px-3.5 font-medium text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60",
          previewSrc ? "rounded-e-none border-e-0" : "",
          selected
            ? "border-primary bg-primary/10 font-semibold text-primary"
            : "bg-card",
        )}
        disabled={disabled}
        onClick={onPick}
        type="button"
      >
        {label}
      </button>
      {previewSrc ? (
        <button
          aria-label={t("voicePreview", { voice: label })}
          className="flex size-11 items-center justify-center rounded-e-full border bg-card outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={() => play(previewSrc)}
          type="button"
        >
          <PlayIcon aria-hidden className="size-4" />
        </button>
      ) : null}
    </li>
  )
}
