"use client"

import type { IntegrationInstagramModel } from "@chatbotx.io/database/types"
import { useParams, useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { disconnectInstagramAction } from "../actions/disconnect-instagram.action"

export function InstagramDisconnect({
  integrationInstagram,
}: {
  integrationInstagram: Pick<IntegrationInstagramModel, "id">
}) {
  const t = useTranslations()
  const router = useRouter()
  const invalidateInboxes = useInvalidateInboxes()
  const [open, setOpen] = useState<boolean>(false)
  const { workspaceId } = useParams<{ workspaceId: string }>()

  const { executeAsync: onDisconnect, isPending: isPendingDisconnect } =
    useAction(
      disconnectInstagramAction.bind(
        null,
        workspaceId,
        integrationInstagram.id,
      ),
      {
        onSuccess: () => {
          invalidateInboxes()
          router.refresh()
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
      featureLabel={t("fields.instagram.label")}
      isPending={isPendingDisconnect}
      onConfirm={onDisconnect}
      onOpenChange={setOpen}
      open={open}
    />
  )
}
