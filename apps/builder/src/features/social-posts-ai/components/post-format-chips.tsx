"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  MAX_THREAD_PIECES,
  MIN_THREAD_PIECES,
  type PostFormat,
} from "@chatbotx.io/utils/post-format"
import { useTranslations } from "next-intl"
import { useId } from "react"
import {
  optionChipClass,
  TOUCH_HEIGHT,
} from "@/features/social-posts/lib/segment-styles"

const PIECE_CHOICES = Array.from(
  { length: MAX_THREAD_PIECES - MIN_THREAD_PIECES + 1 },
  (_, index) => MIN_THREAD_PIECES + index,
)

/**
 * How long the AI writes: its own choice (nothing sent), short, long, or a
 * thread. A thread is offered only when a selected page publishes thread
 * parts (Threads); its piece count shows only while it is chosen.
 */
export const PostFormatChips = ({
  disabled,
  onChange,
  onPiecesChange,
  pieces,
  threadAvailable,
  value,
}: {
  disabled: boolean
  onChange: (format: PostFormat | null) => void
  /** Needed only where a thread can be chosen. */
  onPiecesChange?: (pieces: number) => void
  pieces?: number
  threadAvailable: boolean
  value: PostFormat | null
}) => {
  const t = useTranslations("socialPostsAi.prompt.format")
  const labelId = useId()
  const piecesId = useId()
  const groupName = useId()
  const options: { label: string; value: PostFormat | null }[] = [
    { label: t("auto"), value: null },
    { label: t("short"), value: "short" },
    { label: t("long"), value: "long" },
    ...(threadAvailable
      ? [{ label: t("thread"), value: "thread" as const }]
      : []),
  ]

  return (
    <fieldset aria-labelledby={labelId} className="min-w-0 space-y-1.5">
      <p className="font-semibold text-sm" id={labelId}>
        {t("label")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {options.map((option) => (
          <label
            className={cn(
              optionChipClass(value === option.value),
              "cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
            )}
            key={option.value ?? "auto"}
          >
            <input
              checked={value === option.value}
              className="sr-only"
              disabled={disabled}
              name={groupName}
              onChange={() => onChange(option.value)}
              type="radio"
            />
            {option.label}
          </label>
        ))}
        {value === "thread" && onPiecesChange ? (
          <select
            aria-label={t("piecesLabel")}
            className={cn(
              "h-8 rounded-md border border-input bg-background px-2.5 text-sm",
              TOUCH_HEIGHT,
            )}
            disabled={disabled}
            id={piecesId}
            onChange={(event) => onPiecesChange(Number(event.target.value))}
            value={pieces}
          >
            {PIECE_CHOICES.map((count) => (
              <option key={count} value={count}>
                {t("pieces", { count })}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      {value === "thread" ? (
        <p className="text-muted-foreground text-xs">{t("threadHint")}</p>
      ) : null}
    </fieldset>
  )
}
