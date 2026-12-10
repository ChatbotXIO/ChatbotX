"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import {
  AI_RECONNECT_CODE,
  usePostsAiErrorMessage,
} from "../hooks/use-posts-ai-error-message"
import { integrationsPath } from "../lib/integrations-path"

/** Why an AI call failed, in plain words, with the one action that can help: try again, or reconnect the AI. */
export const AiFailureAlert = ({
  error,
  onRetry,
  workspaceId,
}: {
  error: unknown
  onRetry: () => void
  workspaceId: string
}) => {
  const t = useTranslations()
  const errorMessage = usePostsAiErrorMessage()
  const code = errorCodeOf(error)
  return (
    <p
      className="flex flex-wrap items-center gap-2 text-destructive text-sm"
      role="alert"
    >
      {errorMessage(code)}
      {code === AI_RECONNECT_CODE ? (
        <Link
          className={buttonVariants({
            className: "min-h-11",
            size: "sm",
            variant: "outline",
          })}
          href={integrationsPath(workspaceId)}
        >
          {t("socialPostsAi.errors.reconnectAi")}
        </Link>
      ) : (
        <Button
          className="min-h-11"
          onClick={onRetry}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("composer.retry")}
        </Button>
      )}
    </p>
  )
}
