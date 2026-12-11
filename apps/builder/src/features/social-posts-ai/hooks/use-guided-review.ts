"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { buildContent } from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import { type GuidedFlowState, toComposerState } from "../lib/guided-flow-state"

/**
 * What still stops the flow's post from going out (a gap left, a file a page
 * needs, a text over a limit), from the same check the composer's "n things
 * before posting" uses. It calls no AI.
 */
export const useGuidedReview = ({
  enabled,
  providerOf,
  state,
  workspaceId,
}: {
  /** Only where the answer is shown: the check is not run on every keystroke. */
  enabled: boolean
  providerOf: (destinationId: string) => SocialProvider | undefined
  state: GuidedFlowState
  workspaceId: string
}) => {
  const content = buildContent(toComposerState(state, providerOf))
  return useQuery(
    orpc.socialPostsAiAPIs.privateReviewDraftAPI.queryOptions({
      enabled:
        enabled && state.variants.length > 0 && state.destinationIds.length > 0,
      input: {
        linkUrl: null,
        media: content.media ?? [],
        targets: (content.targets ?? []).flatMap((target) =>
          target.destinationId
            ? [
                {
                  destinationId: target.destinationId,
                  media: target.media,
                  text: target.text,
                },
              ]
            : [],
        ),
        text: content.text ?? null,
        workspaceId,
      },
      placeholderData: keepPreviousData,
    }),
  )
}
