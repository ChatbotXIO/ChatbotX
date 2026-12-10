"use client"

import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { integrationsPath } from "../lib/integrations-path"
import {
  AI_RECONNECT_CODE,
  usePostsAiErrorMessage,
} from "./use-posts-ai-error-message"

/** A failed AI call as a toast; a broken AI connection comes with the way to reconnect it. */
export const useAiErrorToast = (workspaceId: string) => {
  const t = useTranslations()
  const router = useRouter()
  const errorMessage = usePostsAiErrorMessage()
  return (error: unknown) => {
    const code = errorCodeOf(error)
    toast.error(
      errorMessage(code),
      code === AI_RECONNECT_CODE
        ? {
            action: {
              label: t("socialPostsAi.errors.reconnectAi"),
              onClick: () => router.push(integrationsPath(workspaceId)),
            },
          }
        : undefined,
    )
  }
}
