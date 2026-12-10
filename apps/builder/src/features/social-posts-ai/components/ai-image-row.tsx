"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  type PostImageStyle,
  postImageStyles,
} from "@chatbotx.io/utils/post-studio-catalog"
import { ChevronDownIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { MediaCreation } from "../hooks/use-media-creation"
import { integrationsPath } from "../lib/integrations-path"
import type { ImageDrawOptions } from "../lib/media-job-memory"
import { AiChip } from "./ai-chip"
import { MediaJobProgress } from "./media-job-progress"

/** Both texts are cut here (the server takes more for a whole prompt; a post is short). */
const PICTURE_TEXT_MAX_CHARS = 300
/** A whole description is longer than a hint, but still short enough to read at a glance. */
const PICTURE_PROMPT_MAX_CHARS = 600

/**
 * "AI draws for this post" at step 3: one press, one image, drawn on the
 * worker while the seller keeps working. The seller may pick a look (a chip
 * pressed again clears it) and describe the picture; both are optional and
 * sent with the press. Without an image AI the row says how to connect one
 * instead of showing a button that cannot work. The job is the screen's
 * (`creation`), so it keeps running when this row is not on screen.
 */
export const AiImageRow = ({
  canDraw,
  creation,
  disabled,
  onDraw,
  workspaceId,
}: {
  canDraw: boolean
  creation: Pick<
    MediaCreation,
    "cancel" | "errorCode" | "isCanceling" | "phase" | "progress"
  >
  /** The post has no words to draw from, or another paid media is being made. */
  disabled: boolean
  onDraw: (options: ImageDrawOptions) => void
  workspaceId: string
}) => {
  const t = useTranslations()
  const [style, setStyle] = useState<PostImageStyle | undefined>()
  const [direction, setDirection] = useState("")
  const [prompt, setPrompt] = useState("")
  const [advancedOpen, setAdvancedOpen] = useState(false)
  // The two texts exclude each other: a whole description replaces the hints.
  const ownPrompt = prompt.trim()
  const draw = () => {
    const hints = direction.trim()
    onDraw({
      ...(ownPrompt ? { prompt: ownPrompt } : {}),
      ...(!ownPrompt && hints ? { direction: hints } : {}),
      ...(style ? { style } : {}),
    })
  }
  return (
    <div className="space-y-2">
      <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
        {t("socialPostsAi.media.aiRowTitle")}
      </h3>
      {canDraw ? (
        <div className="space-y-3">
          <fieldset className="flex flex-wrap items-center gap-2">
            <legend className="sr-only">
              {t("socialPostsAi.media.styleLabel")}
            </legend>
            {postImageStyles.map((option) => (
              <button
                aria-pressed={style === option}
                className={cn(
                  "min-h-11 cursor-pointer rounded-full border px-3.5 font-semibold text-[15px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  style === option
                    ? "border-primary bg-primary/10 text-primary"
                    : "bg-card",
                )}
                key={option}
                onClick={() => setStyle(style === option ? undefined : option)}
                type="button"
              >
                {t(`socialPostsAi.media.styles.${option}`)}
              </button>
            ))}
          </fieldset>
          <Input
            aria-label={t("socialPostsAi.media.directionLabel")}
            className="min-h-11"
            disabled={ownPrompt !== ""}
            maxLength={PICTURE_TEXT_MAX_CHARS}
            onChange={(event) => setDirection(event.target.value)}
            placeholder={t("socialPostsAi.media.directionLabel")}
            title={ownPrompt ? t("socialPostsAi.media.promptNote") : undefined}
            value={direction}
          />
          <p className="-mt-2 text-[13px] text-muted-foreground">
            {t("socialPostsAi.media.directionExample")}
          </p>
          <div>
            <button
              aria-expanded={advancedOpen}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1 text-[13px] text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={() => setAdvancedOpen(!advancedOpen)}
              type="button"
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("size-4", advancedOpen && "rotate-180")}
              />
              {t("socialPostsAi.media.advancedToggle")}
            </button>
            {advancedOpen ? (
              <div className="space-y-1">
                <Input
                  aria-label={t("socialPostsAi.media.promptLabel")}
                  className="min-h-11"
                  maxLength={PICTURE_PROMPT_MAX_CHARS}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={t("socialPostsAi.media.promptLabel")}
                  value={prompt}
                />
                <p className="text-[13px] text-muted-foreground">
                  {t("socialPostsAi.media.promptNote")}
                </p>
              </div>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <AiChip disabled={disabled} icon onClick={draw}>
              {t("socialPostsAi.media.drawForPost")}
            </AiChip>
          </div>
        </div>
      ) : (
        <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          {t("socialPostsAi.media.noImageAi")}
          <Link
            className={buttonVariants({
              className: "min-h-11",
              size: "sm",
              variant: "outline",
            })}
            href={integrationsPath(workspaceId)}
          >
            {t("socialPostsAi.errors.reconnectAi")}
          </Link>
        </p>
      )}
      <MediaJobProgress
        creation={creation}
        kind="image"
        onRetry={draw}
        workspaceId={workspaceId}
      />
    </div>
  )
}
