"use client"

import { PlayIcon, SquareIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { ChoiceSelect } from "./choice-select"

/** The preview being heard on the page: a new one stops it, so voices never talk over each other. */
let playing: HTMLAudioElement | null = null

export type VoiceSelectOption = {
  label: string
  /** Where the short sample is played from, or none (no sample for this voice). */
  previewSrc: string | null
  value: string
}

/**
 * The voices as one dropdown, with a play/stop button beside it for the chosen
 * voice's sample (when it has one). Choosing only reports the voice; the
 * screen saves it.
 */
export const VoiceSelect = ({
  disabled,
  label,
  onPick,
  options,
  value,
}: {
  disabled: boolean
  /** The dropdown's name. */
  label: string
  onPick: (value: string) => void
  options: readonly VoiceSelectOption[]
  value: string | null
}) => {
  const t = useTranslations("socialPostsAi.video")
  const [isPlaying, setIsPlaying] = useState(false)
  // This picker's own sample: it stops only that one, never another picker's.
  const ownAudio = useRef<HTMLAudioElement | null>(null)
  const chosen = options.find((option) => option.value === value)
  const previewSrc = chosen?.previewSrc ?? null
  const stopOwn = () => {
    const audio = ownAudio.current
    ownAudio.current = null
    audio?.pause()
    if (playing === audio) {
      playing = null
    }
  }
  // Another voice (or leaving the screen) ends the sample being heard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the source is the trigger
  useEffect(() => stopOwn, [previewSrc])
  const toggle = () => {
    if (isPlaying) {
      stopOwn()
      return
    }
    if (!previewSrc) {
      return
    }
    // Pausing fires `pause` on the other picker's audio, which resets its button.
    playing?.pause()
    const audio = new Audio(previewSrc)
    audio.addEventListener("pause", () => setIsPlaying(false))
    audio.addEventListener("ended", () => setIsPlaying(false))
    ownAudio.current = audio
    playing = audio
    setIsPlaying(true)
    // A refused play (no sound allowed, file gone) is not an error to show.
    audio.play().catch(() => setIsPlaying(false))
  }
  return (
    <div className="flex items-center gap-2">
      <ChoiceSelect
        disabled={disabled}
        label={label}
        onPick={onPick}
        options={options}
        placeholder={t("voicePlaceholder")}
        // A voice of the other provider is not this list's choice: shown here,
        // it would read as if that voice belonged to the provider being looked at.
        value={chosen?.value ?? null}
      />
      {previewSrc ? (
        <button
          aria-label={t("voicePreview", { voice: chosen?.label ?? "" })}
          aria-pressed={isPlaying}
          className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-card outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          onClick={toggle}
          type="button"
        >
          {isPlaying ? (
            <SquareIcon aria-hidden className="size-3.5" />
          ) : (
            <PlayIcon aria-hidden className="size-4" />
          )}
        </button>
      ) : null}
    </div>
  )
}
