import {
  type PostReviewIssue,
  reviewIssuesOf,
} from "@chatbotx.io/utils/post-review"
import type {
  ComposerPreviewItem,
  ComposerState,
} from "@/features/social-posts/lib/composer-state"
import { missingFactsOf } from "./prompt-draft"

/**
 * What still stops the composer's post from going out: the preview's issues
 * read by the same rule `reviewDraft` uses (`reviewIssuesOf`), plus the
 * `[NAME]` gaps still in the words. No extra request: the composer already
 * has the preview. `includeMissingFacts` is false for hand-written words,
 * where a bracket is the seller's own.
 */
export const composerReviewOf = (props: {
  includeMissingFacts: boolean
  items: readonly ComposerPreviewItem[]
  state: ComposerState
}): PostReviewIssue[] => [
  ...reviewIssuesOf(
    props.items.map((item) => ({
      destinationId: item.destinationId,
      issues: item.issues,
      mediaCount: item.mediaCount,
      provider: item.provider,
    })),
  ),
  ...(props.includeMissingFacts
    ? missingFactsOf(props.state).map(
        (name): PostReviewIssue => ({
          code: "missingFact",
          destinationId: null,
          detail: name,
        }),
      )
    : []),
]
