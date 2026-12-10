"use client"

import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { toast } from "sonner"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"
import { postActionErrorMessage } from "@/features/social-posts/lib/quota-message"
import { useAiStudioUpdate } from "./use-ai-studio-update"

/**
 * The language the AI writes the composer's post in (`null`: the page's). A
 * saved draft keeps it on the server (`aiStudio.language`). The writes go one
 * after the other, so the server ends on the last one that succeeded; when the
 * latest pick fails the screen goes back to that value (the last one the
 * server confirmed, never merely the one shown before) and says why.
 */
export const usePostLanguage = (
  socialPost: ComposerPost | undefined,
  workspaceId: string,
): {
  changeLanguage: (next: string | null) => void
  language: string | null
} => {
  const t = useTranslations()
  const saved = socialPost?.aiStudio?.language ?? null
  const [language, setLanguage] = useState<string | null>(saved)
  // What the server has: only a successful write moves it.
  const confirmed = useRef<string | null>(saved)
  const latestPick = useRef(0)
  const writes = useRef<Promise<void>>(Promise.resolve())
  // A saved language refreshes the post, so reopening the draft reads it back
  // (the composer keeps its own content state; only the cache is refreshed).
  const studio = useAiStudioUpdate(workspaceId)
  const changeLanguage = (next: string | null) => {
    setLanguage(next)
    if (socialPost?.status !== "draft") {
      return
    }
    latestPick.current += 1
    const pick = latestPick.current
    const { id } = socialPost
    writes.current = writes.current.then(async () => {
      try {
        await studio.mutateAsync({ id, language: next, workspaceId })
        confirmed.current = next
      } catch (error) {
        toast.error(
          postActionErrorMessage(
            error instanceof Error ? error : new Error(String(error)),
            t,
          ),
        )
        // A later pick is still on its way: its own outcome decides.
        if (pick === latestPick.current) {
          setLanguage(confirmed.current)
        }
      }
    })
  }
  return { changeLanguage, language }
}
