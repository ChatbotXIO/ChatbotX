import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"
import { postActionErrorMessage } from "@/features/social-posts/lib/quota-message"
import { useAiStudioUpdate } from "./use-ai-studio-update"

/**
 * Whether the composer's text was written by the idea cards of the empty
 * editor. A saved post keeps it on the server (`aiStudio.aiFilled`), so it
 * follows the post to another device; a new post's first save writes it
 * (`useComposerSubmit`) before the composer reloads on the post's address.
 */
export const useAiFilled = (
  socialPost: Pick<ComposerPost, "aiStudio" | "id"> | undefined,
  workspaceId: string,
) => {
  const t = useTranslations()
  // Nothing on screen reads the flag back from the post, so no refresh.
  const studio = useAiStudioUpdate(workspaceId, { refresh: false })
  const [aiFilled, setAiFilled] = useState(
    () => socialPost?.aiStudio?.aiFilled === true,
  )
  return {
    aiFilled,
    set: (filled: boolean) => {
      if (filled === aiFilled) {
        return
      }
      setAiFilled(filled)
      if (socialPost) {
        studio.mutate(
          {
            aiFilled: filled ? true : null,
            id: socialPost.id,
            workspaceId,
          },
          {
            onError: (error) => {
              setAiFilled(!filled)
              toast.error(postActionErrorMessage(error, t))
            },
          },
        )
      }
    },
  }
}
