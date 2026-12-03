"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"

type DisableAgentDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
}

/** Turning off is lazy: conversations come back when the customer next writes. */
export function DisableAgentDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
}: DisableAgentDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const queryClient = useQueryClient()
  // Turning off changes the routing roles: a cached snapshot must not become
  // the "before" of the next go-live.
  const refreshRoles = () =>
    queryClient.invalidateQueries({
      queryKey: orpc.integrationWhatsappAPIs.getWhatsappRoutingRolesAPI.key(),
    })

  const disable = useMutation(
    orpc.metaBusinessAgentAPIs.disable.mutationOptions({
      onSuccess: async () => {
        await Promise.all([invalidate("agent"), refreshRoles()])
        toast.success(t("messages.savedSuccessfully"))
        onOpenChange(false)
      },
      // The rollback may have succeeded at Meta before a later step failed.
      onError: async (error) => {
        toast.error(errorMessage(error))
        await Promise.all([invalidate("agent"), refreshRoles()])
      },
    }),
  )

  return (
    <ConfirmDialog
      confirmLabel={t("metaBusinessAgent.disable.confirm")}
      description={t("metaBusinessAgent.disable.description")}
      destructive
      isPending={disable.isPending}
      onConfirm={() => disable.mutate({ workspaceId, inboxId })}
      onOpenChange={onOpenChange}
      open={open}
      title={t("metaBusinessAgent.disable.title")}
    >
      <p className="flex items-start gap-2 text-sm">
        <CheckCircle2Icon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400"
        />
        <span>{t("metaBusinessAgent.disable.newCustomers")}</span>
      </p>
    </ConfirmDialog>
  )
}
