"use client"

import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { integrationsPath } from "../lib/integrations-path"
import { invalidateAiStatus } from "./use-ai-status"
import {
  AI_NOT_CONNECTED_CODE,
  needsAiConnection,
  usePostsAiErrorMessage,
} from "./use-posts-ai-error-message"

/**
 * A failed AI call as a toast. An AI that is gone or broken comes with the way
 * to connect it; one disconnected meanwhile also refreshes the page's own
 * "connect an AI" state. `ownMessages` words the codes only the caller knows.
 */
export const useAiErrorToast = (
  workspaceId: string,
  ownMessages: Record<string, string> = {},
) => {
  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()
  const errorMessage = usePostsAiErrorMessage()
  return (error: unknown) => {
    const code = errorCodeOf(error)
    toast.error(
      ownMessages[code] ?? errorMessage(code),
      needsAiConnection(code)
        ? {
            action: {
              label: t("socialPostsAi.errors.reconnectAi"),
              onClick: () => router.push(integrationsPath(workspaceId)),
            },
          }
        : undefined,
    )
    if (code === AI_NOT_CONNECTED_CODE) {
      invalidateAiStatus(queryClient)
    }
  }
}
