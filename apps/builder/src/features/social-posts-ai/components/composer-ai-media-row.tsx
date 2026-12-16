"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { SparklesIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ComposerMediaActions } from "./composer-media-maker"

/**
 * The composer's "Create an image" / "Create a video" buttons, next to "Add
 * media" (the editor's `mediaActions` slot). They are offered for every post
 * the AI can draw for, not only when a page needs files, so a Facebook-only
 * post gets AI media too. Both share the one busy flag: one paid job at a time.
 */
export const ComposerAiMediaRow = ({
  disabled,
  media,
}: {
  disabled: boolean
  /** `undefined`: the AI status is not known yet. */
  media: ComposerMediaActions | undefined
}) => {
  const t = useTranslations()
  if (!(media?.canDrawImages || media?.canMakeVideo)) {
    return null
  }
  const isDisabled = disabled || media.isBusy
  return (
    <>
      {media.canDrawImages ? (
        <Button
          disabled={isDisabled}
          onClick={media.drawImage}
          size="sm"
          type="button"
          variant="outline"
        >
          <SparklesIcon />
          {t("socialPostsAi.inline.createImage")}
        </Button>
      ) : null}
      {media.canMakeVideo ? (
        <Button
          disabled={isDisabled}
          onClick={media.makeVideo}
          size="sm"
          type="button"
          variant="outline"
        >
          <SparklesIcon />
          {t("socialPostsAi.inline.createVideo")}
        </Button>
      ) : null}
    </>
  )
}
