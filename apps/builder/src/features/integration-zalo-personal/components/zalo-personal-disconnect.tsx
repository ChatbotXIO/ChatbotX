"use client"

import { useParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { disconnectZaloPersonalAction } from "../actions/disconnect.action"
import { useInvalidateZaloPersonal } from "./use-invalidate-zalo-personal"

export function ZaloPersonalDisconnect({
  integrationId,
}: {
  integrationId: string
}) {
  const t = useTranslations()
  const invalidateAccounts = useInvalidateZaloPersonal()
  const invalidateInboxes = useInvalidateInboxes()
  const [open, setOpen] = useState(false)
  const { workspaceId } = useParams<{ workspaceId: string }>()

  const { executeAsync: onDisconnect, isPending } = useAction(
    disconnectZaloPersonalAction.bind(null, workspaceId, integrationId),
    {
      onSuccess: () => {
        invalidateAccounts()
        invalidateInboxes()
        setOpen(false)
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  return (
    <DisconnectIntegrationDialog
      featureLabel={t("fields.zaloPersonal.label")}
      isPending={isPending}
      onConfirm={() => onDisconnect()}
      onOpenChange={setOpen}
      open={open}
    />
  )
}
