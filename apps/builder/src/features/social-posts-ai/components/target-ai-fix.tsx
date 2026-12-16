"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import type { PostReviewIssue } from "@chatbotx.io/utils/post-review"
import { useTranslations } from "next-intl"
import { useRef } from "react"
import { toast } from "sonner"
import type {
  ComposerMedia,
  ComposerTarget,
} from "@/features/social-posts/lib/composer-state"
import { usePostTextCall } from "../hooks/use-post-text-call"
import { showUndoToast } from "../lib/undo-toast"
import { AiChip } from "./ai-chip"
import { AiFailureAlert } from "./ai-failure-alert"

type OwnText = Pick<ComposerTarget, "customised" | "text">

/**
 * The fixes next to a destination's own problems: "Shorten for <name>" (one
 * `fit` call for this destination alone) when its text is over the limit, and
 * "Use the product image" when it needs files and the post is linked to a
 * product. The problems are the review's own kinds (`tooLong`,
 * `mediaRequired`, the one rule `reviewIssuesOf` applies); a fix is offered
 * only for the problem it solves.
 */
export const TargetAiFix = ({
  canWrite,
  currentMedia,
  destinationId,
  destinationName,
  disabled,
  language,
  onChange,
  onUseMedia,
  productImages,
  provider,
  review,
  sourceText,
  target,
  workspaceId,
}: {
  /** A writing AI is connected (known once for the whole composer). */
  canWrite: boolean
  currentMedia: readonly ComposerMedia[]
  destinationId: string
  destinationName: string
  disabled: boolean
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  onChange: (changes: OwnText) => void
  /** Replaces the post's shared files. */
  onUseMedia: (media: ComposerMedia[]) => void
  /** Images of the product the post is linked to; empty when it is not linked. */
  productImages: readonly ComposerMedia[]
  provider: SocialProvider
  /** The review's issues of this destination. */
  review: readonly PostReviewIssue[]
  /** The text this destination would publish now. */
  sourceText: string
  target: OwnText
  workspaceId: string
}) => {
  const t = useTranslations()
  const call = usePostTextCall(workspaceId, { language })
  const latest = useRef({ sourceText, target })
  latest.current = { sourceText, target }

  const isTooLong = review.some((issue) => issue.code === "tooLong")
  const needsFiles = review.some((issue) => issue.code === "mediaRequired")
  // Only the images the post does not carry yet are added.
  const toAdd = productImages.filter(
    (image) => !currentMedia.some((file) => file.url === image.url),
  )
  const canUseProduct = needsFiles && toAdd.length > 0
  const canShorten = isTooLong && canWrite && sourceText.trim() !== ""

  const shorten = () => {
    const asked = latest.current
    call.ask(
      {
        destinationIds: [destinationId],
        mode: "fit",
        providers: [provider],
        text: asked.sourceText,
      },
      (result) => {
        const text = result.variants[0]?.text
        // The seller kept typing: their newer words are not replaced.
        if (!text) {
          return
        }
        if (latest.current.sourceText !== asked.sourceText) {
          toast.info(t("socialPostsAi.inline.outdated"))
          return
        }
        onChange({ customised: true, text })
        showUndoToast({
          message: t("socialPostsAi.inline.shortened", {
            name: destinationName,
          }),
          onUndo: () => onChange(asked.target),
          undoLabel: t("actions.undo"),
        })
      },
    )
  }
  const useProduct = () => {
    const before = [...currentMedia]
    onUseMedia([...before, ...toAdd])
    showUndoToast({
      message: t("socialPostsAi.inline.productImageAdded"),
      onUndo: () => onUseMedia(before),
      undoLabel: t("actions.undo"),
    })
  }

  if (!(canShorten || canUseProduct)) {
    return null
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {canShorten ? (
          <AiChip disabled={disabled || call.isPending} icon onClick={shorten}>
            {t("socialPostsAi.inline.shorten", { name: destinationName })}
          </AiChip>
        ) : null}
        {canUseProduct ? (
          <AiChip disabled={disabled} onClick={useProduct}>
            {t("socialPostsAi.inline.useProductImage")}
          </AiChip>
        ) : null}
      </div>
      {call.error ? (
        <AiFailureAlert
          error={call.error}
          onRetry={shorten}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}
