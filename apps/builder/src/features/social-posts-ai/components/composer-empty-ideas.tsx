"use client"

import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { orpc } from "@/lib/orpc/query"
import type { applyRewrite } from "../lib/prompt-draft"
import { AiFailureAlert } from "./ai-failure-alert"
import { IdeaCards } from "./idea-cards"

/** Three cards fit above the keyboard; more would push the editor away. */
const MAX_CARDS = 3

/**
 * "Not sure what to write?" under the empty content box: three ideas, one press
 * writes the post for every selected channel. Nothing is asked of the AI until
 * the seller presses "Suggest ideas", and nothing shows once they type.
 */
export const ComposerEmptyIdeas = ({
  destinationIds,
  disabled,
  language,
  onFill,
  text,
  workspaceId,
}: {
  destinationIds: readonly string[]
  disabled: boolean
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  onFill: (variants: Parameters<typeof applyRewrite>[1]) => void
  /** The shared text now: the answer is dropped when it is no longer empty. */
  text: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const empty = !text.trim()
  const latestEmpty = useRef(empty)
  latestEmpty.current = empty
  const wanted = empty && destinationIds.length > 0 && !disabled
  const status = useQuery(
    orpc.socialPostsAiAPIs.privateGetStatusAPI.queryOptions({
      enabled: wanted,
      input: { workspaceId },
    }),
  )
  const canWrite = status.data?.ai.canWrite === true
  const [picked, setPicked] = useState<PostIdea | null>(null)
  const draft = useMutation(
    orpc.socialPostsAiAPIs.privateDraftFromIdeaAPI.mutationOptions({
      onError: async (error) => {
        // The AI was disconnected meanwhile: the status must say so.
        if (errorCodeOf(error) === "aiNotConnected") {
          await queryClient.invalidateQueries({
            queryKey: orpc.socialPostsAiAPIs.privateGetStatusAPI.key(),
          })
        }
      },
      onSuccess: (result) => {
        // The seller typed while it was being written: their words win.
        if (latestEmpty.current) {
          onFill(result.variants)
        }
      },
    }),
  )
  const write = (idea: PostIdea, fresh = false) => {
    if (draft.isPending) {
      return
    }
    setPicked(idea)
    draft.reset()
    draft.mutate({
      destinations: [...destinationIds],
      idea,
      idempotencyKey: fresh ? crypto.randomUUID() : undefined,
      language: language ?? undefined,
      workspaceId,
    })
  }

  // Nothing shows before the AI is known to be able to write.
  if (!(wanted && canWrite)) {
    return null
  }
  return (
    <section
      aria-busy={draft.isPending}
      aria-labelledby="composer-empty-ideas"
      className="space-y-2"
    >
      <h3 className="font-semibold text-[15px]" id="composer-empty-ideas">
        {t("socialPostsAi.composerIdeas.title")}
      </h3>
      {draft.error && picked ? (
        <AiFailureAlert
          error={draft.error}
          onRetry={() => write(picked, true)}
          workspaceId={workspaceId}
        />
      ) : null}
      <IdeaCards
        count={MAX_CARDS}
        disabled={draft.isPending}
        language={language}
        onPick={write}
        workspaceId={workspaceId}
      />
    </section>
  )
}
