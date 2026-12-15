"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon, SendIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"

type Props = {
  /** The saved automation; absent on the create form, where the button is disabled. */
  automationId?: string
  /** Test this reply rule's private reply instead of the default one. */
  replyRuleId?: string
  /** Unsaved edits would not be what the link sends, so the button waits for a save. */
  isDirty: boolean
}

/**
 * Sends the saved private reply to the tester's own Messenger: it asks for a
 * one-time m.me link and opens it. Messenger then shows the Page's chat, and
 * tapping Get Started (or sending anything) delivers the reply.
 */
export function TestOnMessengerButton({
  automationId,
  replyRuleId,
  isDirty,
}: Props) {
  const t = useTranslations("commentAutomation.testOnMessenger")
  const workspaceId = useWorkspaceId()
  const createLink = useMutation(
    orpc.commentAutomationsAPI.createTestLinkAPI.mutationOptions({
      onSuccess: ({ url }) => {
        window.open(url, "_blank", "noopener,noreferrer")
        toast.success(t("opened"))
      },
      onError: (error) => toast.error(error.message),
    }),
  )

  const disabled = !automationId || isDirty || createLink.isPending
  const button = (
    <Button
      disabled={disabled}
      onClick={() => {
        if (automationId) {
          createLink.mutate({ workspaceId, id: automationId, replyRuleId })
        }
      }}
      size="sm"
      type="button"
      variant="outline"
    >
      {createLink.isPending ? (
        <Loader2Icon className="animate-spin" />
      ) : (
        <SendIcon className="h-4 w-4" />
      )}
      {t("button")}
    </Button>
  )

  if (!(automationId && !isDirty)) {
    return (
      <Tooltip>
        {/* A disabled button fires no pointer events, so the span carries the hover. */}
        <TooltipTrigger render={<span className="inline-flex" />}>
          {button}
        </TooltipTrigger>
        <TooltipContent>{t("saveFirst")}</TooltipContent>
      </Tooltip>
    )
  }
  return button
}
