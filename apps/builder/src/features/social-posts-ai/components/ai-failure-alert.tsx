"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import {
  useAiConnectLink,
  usePostsAiErrorMessage,
} from "../hooks/use-posts-ai-error-message"
import { AiConnectLink } from "./ai-connect-link"

/** Why an AI call failed, in plain words, with the one action that can help: try again, or reconnect the AI. */
export const AiFailureAlert = ({
  error,
  onRetry,
  workspaceId,
}: {
  error: unknown
  /** Absent where the action's own button is still on screen. */
  onRetry?: () => void
  workspaceId: string
}) => {
  const t = useTranslations()
  const errorMessage = usePostsAiErrorMessage()
  const code = errorCodeOf(error)
  const needsConnection = useAiConnectLink(workspaceId)(code) !== null
  return (
    <p
      className="flex flex-wrap items-center gap-2 text-destructive text-sm"
      role="alert"
    >
      {errorMessage(code)}
      <AiConnectLink code={code} workspaceId={workspaceId} />
      {onRetry && !needsConnection ? (
        <Button
          className="pointer-coarse:min-h-11"
          onClick={onRetry}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("composer.retry")}
        </Button>
      ) : null}
    </p>
  )
}
