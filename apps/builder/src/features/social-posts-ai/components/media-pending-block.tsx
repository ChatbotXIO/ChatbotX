"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import type { LibraryFile } from "@/features/social-posts/lib/composer-state"
import { TOUCH_HEIGHT } from "@/features/social-posts/lib/segment-styles"
import type { MediaCreation } from "../hooks/use-media-creation"
import { useMediaErrorMessage } from "../hooks/use-media-error-message"
import type { PromptMediaView } from "../hooks/use-prompt-media"
import { AiChip } from "./ai-chip"
import { MediaJobProgress } from "./media-job-progress"
import { NeedsInputNote } from "./needs-input-note"

/**
 * The image of a post written from one sentence, under the text: being
 * prepared (the text is already editable), drawn by AI with the two ways to
 * change it, or not made. The files themselves are listed by the editor. The
 * running state is the one progress block every AI image and video uses.
 */
export const MediaPendingBlock = ({
  blockedNames,
  creation,
  disabled,
  onChooseOwn,
  onDrawAnother,
  view,
  workspaceId,
}: {
  /** Destinations that cannot publish without an image or a video yet. */
  blockedNames: string[]
  creation: Pick<
    MediaCreation,
    "cancel" | "errorCode" | "isCanceling" | "phase" | "progress"
  >
  disabled: boolean
  onChooseOwn: (file: LibraryFile) => void
  onDrawAnother: () => void
  view: PromptMediaView
  workspaceId: string
}) => {
  const t = useTranslations()
  const errorMessage = useMediaErrorMessage()
  if (view.kind === "none") {
    return null
  }
  const mine = (
    <MediaLibraryTrigger onSelect={onChooseOwn} workspaceId={workspaceId}>
      <Button
        className={TOUCH_HEIGHT}
        disabled={disabled}
        size="sm"
        type="button"
        variant="dashed"
      >
        {view.kind === "failed"
          ? t("socialPostsAi.draft.mediaChoose")
          : t("socialPostsAi.draft.mediaUseMine")}
      </Button>
    </MediaLibraryTrigger>
  )
  if (view.kind === "preparing") {
    return (
      <MediaJobProgress
        actions={mine}
        creation={creation}
        kind="image"
        onRetry={onDrawAnother}
        title={t("socialPostsAi.draft.mediaPreparing")}
        workspaceId={workspaceId}
      />
    )
  }
  return (
    <section className="space-y-2">
      {view.kind === "failed" ? (
        <NeedsInputNote>
          {t("socialPostsAi.draft.mediaFailed")}{" "}
          {errorMessage(creation.errorCode)}
          {blockedNames.length > 0
            ? ` ${t("socialPostsAi.draft.mediaRequiredFor", {
                names: blockedNames.join(", "),
              })}`
            : ""}
        </NeedsInputNote>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {view.kind === "drawn" ? (
          <span className="rounded-md bg-primary/10 px-2 py-0.5 font-semibold text-primary text-xs">
            {t("socialPostsAi.draft.mediaDrawnByAi")}
          </span>
        ) : null}
        <AiChip disabled={disabled} onClick={onDrawAnother}>
          {view.kind === "failed"
            ? t("composer.retry")
            : t("socialPostsAi.draft.mediaDrawAnother")}
        </AiChip>
        {mine}
      </div>
    </section>
  )
}
