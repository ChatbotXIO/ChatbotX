import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { invalidateSocialPost } from "../lib/invalidate-social-post"
import { postActionErrorMessage } from "../lib/quota-message"

/** Copies a post into a new draft and opens it. */
export const useDuplicatePost = (workspaceId: string) => {
  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()
  return useMutation(
    orpc.socialPostsAPIs.privateDuplicateSocialPostAPI.mutationOptions({
      onError: (error) => toast.error(postActionErrorMessage(error, t)),
      onSuccess: async (copy) => {
        await invalidateSocialPost(queryClient, workspaceId, copy.id)
        router.push(`/space/${workspaceId}/posts/${copy.id}/edit`)
      },
    }),
  )
}
