"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { usePostTextCall } from "../hooks/use-post-text-call"
import { MAX_AI_INPUT_CHARS } from "../lib/limits"
import { showUndoToast } from "../lib/undo-toast"
import { AiChip } from "./ai-chip"
import { AiFailureAlert } from "./ai-failure-alert"

/**
 * One suggested first comment, a paid AI call made only when the seller presses
 * "Suggest a first comment", kept while the field stays open. Pressing the
 * suggestion puts it in the field; the post changes only then.
 */
export const FirstCommentSuggestion = ({
  destinationId,
  hidden,
  language,
  onUse,
  postText,
  provider,
  workspaceId,
}: {
  destinationId: string
  /** The field has text now: stay mounted, so the answer is kept, but show nothing. */
  hidden: boolean
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  /** Sets the field's text; "Undo" sets it back to empty. */
  onUse: (text: string) => void
  /** This destination's own post text, which the comment goes under. */
  postText: string
  provider: SocialProvider
  workspaceId: string
}) => {
  const t = useTranslations()
  const call = usePostTextCall(workspaceId, { language })
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const ask = () =>
    call.ask(
      {
        destinationIds: [destinationId],
        mode: "firstComment",
        providers: [provider],
        text: postText.slice(0, MAX_AI_INPUT_CHARS),
      },
      (result) => {
        const text = result.variants[0]?.text
        if (text) {
          setSuggestion(text)
        }
      },
    )
  if (hidden || postText.trim() === "") {
    return null
  }
  return (
    <div className="space-y-2">
      {suggestion || call.isPending || call.error ? null : (
        <AiChip icon onClick={ask}>
          {t("socialPostsAi.inline.suggestFirstComment")}
        </AiChip>
      )}
      {call.isPending ? (
        <Skeleton aria-busy className="h-11 w-full rounded-lg" />
      ) : null}
      {suggestion ? (
        <button
          aria-label={t("socialPostsAi.inline.useFirstComment", {
            text: suggestion,
          })}
          className="min-h-8 pointer-coarse:min-h-11 w-full cursor-pointer rounded-lg bg-primary/10 px-3 py-2 text-start text-[13px] leading-snug outline-none hover:bg-primary/15 focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={() => {
            onUse(suggestion)
            showUndoToast({
              message: t("socialPostsAi.inline.firstCommentAdded"),
              onUndo: () => onUse(""),
              undoLabel: t("actions.undo"),
            })
          }}
          type="button"
        >
          {suggestion}
        </button>
      ) : null}
      {call.error ? (
        <AiFailureAlert
          error={call.error}
          onRetry={ask}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}
