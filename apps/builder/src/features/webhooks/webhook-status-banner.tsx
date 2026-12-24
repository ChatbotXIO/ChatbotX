"use client"

import type { WebhookModel } from "@chatbotx.io/database/types"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { NoticeAlert } from "@/components/notice-alert"
import { orpc } from "@/lib/orpc/query"
import { resumeWebhookAction } from "./actions/resume-webhook-action"

type WebhookStatusBannerProps = {
  workspaceId: string
  webhook: Pick<WebhookModel, "disabledAt" | "id" | "pausedUntil">
}

/** Tells the owner that deliveries stopped (and why), with the one action that restarts them. */
export function WebhookStatusBanner({
  workspaceId,
  webhook,
}: WebhookStatusBannerProps) {
  const t = useTranslations()
  const format = useFormatter()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { execute, isPending } = useAction(
    resumeWebhookAction.bind(null, workspaceId, webhook.id),
    {
      onSuccess: () => {
        toast.success(t("webhooks.status.resumed"))
        queryClient.invalidateQueries({ queryKey: orpc.webhooksAPI.key() })
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("webhooks.status.resumeFailed"))
      },
    },
  )

  const { pausedUntil } = webhook
  let notice: {
    title: string
    body: string
    tone: "destructive" | "warning"
  } | null = null
  if (webhook.disabledAt) {
    notice = {
      title: t("webhooks.status.disabledTitle"),
      body: t("webhooks.status.disabledBody"),
      tone: "destructive",
    }
  } else if (pausedUntil && pausedUntil > new Date()) {
    notice = {
      title: t("webhooks.status.pausedTitle"),
      body: t("webhooks.status.pausedBody", {
        time: format.dateTime(pausedUntil, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
      }),
      tone: "warning",
    }
  }
  if (!notice) {
    return null
  }

  return (
    <NoticeAlert
      actions={
        <Button disabled={isPending} onClick={() => execute()} size="sm">
          {isPending ? <Loader2Icon className="animate-spin" /> : null}
          {t("actions.resume")}
        </Button>
      }
      title={notice.title}
      tone={notice.tone}
    >
      {notice.body}
    </NoticeAlert>
  )
}
