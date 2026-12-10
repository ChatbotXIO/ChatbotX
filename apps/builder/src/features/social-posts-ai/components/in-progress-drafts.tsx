"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { RemoveDialog } from "@/features/social-posts/components/remove-dialog"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"
import { invalidateSocialPost } from "@/features/social-posts/lib/invalidate-social-post"
import { postActionErrorMessage } from "@/features/social-posts/lib/quota-message"
import { orpc } from "@/lib/orpc/query"

const MAX_SHOWN = 3

const DraftRow = ({
  onContinue,
  post,
  readOnly,
  workspaceId,
}: {
  onContinue: (socialPostId: string) => void
  post: ComposerPost
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const remove = useMutation(
    orpc.socialPostsAPIs.privateDeleteSocialPostAPI.mutationOptions({
      onError: (error) => toast.error(postActionErrorMessage(error, t)),
      onSuccess: async (_, variables) => {
        toast.success(t("posts.composed.deleted"))
        await invalidateSocialPost(queryClient, workspaceId, variables.id)
      },
    }),
  )
  const state = post.aiStudio?.guided?.state
  const text = state?.variants[0]?.text ?? ""
  const missing = state?.missingFacts.length ?? 0
  return (
    <li className="flex items-center justify-between gap-2 rounded-xl border bg-card px-3.5 py-3">
      <span className="min-w-0">
        <span className="block truncate font-medium text-sm">
          {text || t("socialPostsAi.guided.inProgress.noText")}
        </span>
        {missing > 0 ? (
          <span className="text-amber-700 text-xs dark:text-amber-400">
            {t("socialPostsAi.guided.inProgress.missing", { count: missing })}
          </span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <RemoveDialog
          busy={readOnly || remove.isPending}
          confirmLabel={t("socialPostsAi.guided.inProgress.delete")}
          description={t("posts.composed.deleteDescription")}
          onConfirm={() => remove.mutate({ id: post.id, workspaceId })}
          title={t("posts.composed.deleteTitle")}
          triggerClassName="min-h-11 rounded-xl"
          triggerLabel={t("socialPostsAi.guided.inProgress.delete")}
        />
        <Button
          className="min-h-11 rounded-xl"
          disabled={readOnly}
          onClick={() => onContinue(post.id)}
          type="button"
          variant="outline"
        >
          {t("socialPostsAi.guided.inProgress.continue")}
        </Button>
      </span>
    </li>
  )
}

/**
 * "In progress": the posts the seller left half-made in the guided flow, still
 * drafts, with what they still need, a way back to the step they stopped at
 * and a way to throw them away. Nothing renders until there is one. The
 * server keeps the flow's state with each draft (`aiStudio.guided`), so the
 * list is the same on every device.
 */
export const InProgressDrafts = ({
  onContinue,
  readOnly,
  workspaceId,
}: {
  onContinue: (socialPostId: string) => void
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const drafts = useQuery(
    orpc.socialPostsAPIs.privateListSocialPostsAPI.queryOptions({
      input: { aiStudio: "guided", limit: MAX_SHOWN, workspaceId },
    }),
  )
  const items = drafts.data?.items ?? []

  if (items.length === 0) {
    return null
  }
  return (
    <section
      aria-label={t("socialPostsAi.guided.inProgress.title")}
      className="space-y-2"
    >
      <h2 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
        {t("socialPostsAi.guided.inProgress.title")}
      </h2>
      <ul className="space-y-2">
        {items.map((post) => (
          <DraftRow
            key={post.id}
            onContinue={onContinue}
            post={post}
            readOnly={readOnly}
            workspaceId={workspaceId}
          />
        ))}
      </ul>
    </section>
  )
}
