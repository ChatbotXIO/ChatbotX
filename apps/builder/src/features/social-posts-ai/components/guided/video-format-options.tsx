"use client"

import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  type SlideshowVideoAspect,
  slideshowVideoAspects,
} from "@chatbotx.io/utils/post-video-format"
import { ChevronDownIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"

/** The look of each shape, drawn small next to its name. */
const SHAPE_CLASS: Record<SlideshowVideoAspect, string> = {
  "1:1": "size-4",
  "4:5": "h-5 w-4",
  "9:16": "h-5 w-[11px]",
}

const FORMAT_LABEL_KEY = {
  "1:1": "socialPostsAi.video.formatSquare",
  "4:5": "socialPostsAi.video.formatFeed",
  "9:16": "socialPostsAi.video.formatVertical",
} as const

export type VideoFormat = {
  aspect: SlideshowVideoAspect
  captions: boolean
  transitions: boolean
}

export const DEFAULT_VIDEO_FORMAT: VideoFormat = {
  aspect: "9:16",
  captions: true,
  transitions: true,
}

const SwitchRow = ({
  checked,
  disabled,
  hint,
  label,
  onChange,
}: {
  checked: boolean
  disabled: boolean
  hint: string
  label: string
  onChange: (checked: boolean) => void
}) => (
  <div className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3.5 py-3">
    <div>
      <p className="font-semibold text-sm">{label}</p>
      <p className="text-muted-foreground text-xs">{hint}</p>
    </div>
    <Switch
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
    />
  </div>
)

/**
 * The slideshow's shape as three small chips (the default is chosen, so one
 * press still renders), and under "Customize" the two things that are on by
 * default: the fade between scenes and the sentence shown on the video.
 */
export const VideoFormatOptions = ({
  disabled,
  onChange,
  value,
}: {
  disabled: boolean
  onChange: (value: VideoFormat) => void
  value: VideoFormat
}) => {
  const t = useTranslations()
  const [customizing, setCustomizing] = useState(false)
  return (
    <div className="space-y-2">
      <fieldset className="flex flex-wrap items-center gap-2">
        <legend className="sr-only">
          {t("socialPostsAi.video.formatLabel")}
        </legend>
        {slideshowVideoAspects.map((aspect) => (
          <button
            aria-pressed={value.aspect === aspect}
            className={cn(
              "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3.5 font-semibold text-[15px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
              value.aspect === aspect
                ? "border-primary bg-primary/10 text-primary"
                : "bg-card",
            )}
            disabled={disabled}
            key={aspect}
            onClick={() => onChange({ ...value, aspect })}
            type="button"
          >
            <span
              aria-hidden
              className={cn("rounded-[3px] border-2", SHAPE_CLASS[aspect])}
            />
            {t(FORMAT_LABEL_KEY[aspect])}
          </button>
        ))}
      </fieldset>
      <p className="text-[13px] text-muted-foreground">
        {t("socialPostsAi.video.formatHint")}
      </p>
      <div>
        <button
          aria-expanded={customizing}
          className="inline-flex min-h-11 cursor-pointer items-center gap-1 text-[13px] text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={() => setCustomizing(!customizing)}
          type="button"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-4", customizing && "rotate-180")}
          />
          {t("socialPostsAi.video.customize")}
        </button>
        {customizing ? (
          <div className="space-y-2">
            <SwitchRow
              checked={value.transitions}
              disabled={disabled}
              hint={t("socialPostsAi.video.transitionsHint")}
              label={t("socialPostsAi.video.transitions")}
              onChange={(transitions) => onChange({ ...value, transitions })}
            />
            <SwitchRow
              checked={value.captions}
              disabled={disabled}
              hint={t("socialPostsAi.video.captionsHint")}
              label={t("socialPostsAi.video.captions")}
              onChange={(captions) => onChange({ ...value, captions })}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
