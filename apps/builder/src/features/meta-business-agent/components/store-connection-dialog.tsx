"use client"

import type { ExternalAgentConnectorErrorCode } from "@chatbotx.io/database/partials"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { useMutation } from "@tanstack/react-query"
import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"

type StoreDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
}

const CONNECT_FAILURE_KEYS = {
  invalidAppUrl: "metaBusinessAgent.storeConnection.errors.invalidAppUrl",
  nameTaken: "metaBusinessAgent.storeConnection.errors.nameTaken",
  providerRejected: "metaBusinessAgent.storeConnection.errors.providerRejected",
  providerUnavailable:
    "metaBusinessAgent.storeConnection.errors.providerUnavailable",
  smokeTestFailed: "metaBusinessAgent.storeConnection.errors.smokeTestFailed",
  toolSetupFailed: "metaBusinessAgent.storeConnection.errors.toolSetupFailed",
} as const satisfies Record<ExternalAgentConnectorErrorCode, string>

const ReadableItem = ({
  icon,
  text,
}: {
  icon: "can" | "cannot"
  text: string
}) => (
  <li className="flex items-start gap-2 text-sm">
    {icon === "can" ? (
      <CheckIcon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400"
      />
    ) : (
      <XIcon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
    )}
    <span>{text}</span>
  </li>
)

/** Confirms sharing the store's products and hours with Meta AI, then connects. */
export function StoreConnectionDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
}: StoreDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [failure, setFailure] = useState<string | null>(null)

  const connect = useMutation(
    orpc.metaBusinessAgentAPIs.connectStore.mutationOptions({
      onSuccess: async (connection) => {
        await invalidate("storeConnection")
        if (connection.status === "failed") {
          setFailure(
            connection.errorCode
              ? t(CONNECT_FAILURE_KEYS[connection.errorCode])
              : t("metaBusinessAgent.storeConnection.failed"),
          )
          return
        }
        setFailure(null)
        toast.success(t("messages.savedSuccessfully"))
        onOpenChange(false)
      },
      onError: async (error) => {
        setFailure(errorMessage(error))
        await invalidate("storeConnection")
      },
    }),
  )

  return (
    <ConfirmDialog
      confirmLabel={
        failure
          ? t("metaBusinessAgent.storeConnection.tryAgain")
          : t("metaBusinessAgent.storeConnection.confirm")
      }
      description={t("metaBusinessAgent.storeConnection.description")}
      isPending={connect.isPending}
      onConfirm={() => connect.mutate({ workspaceId, inboxId })}
      onOpenChange={(next) => {
        if (!next) {
          setFailure(null)
        }
        onOpenChange(next)
      }}
      open={open}
      title={t("metaBusinessAgent.storeConnection.title")}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <p className="font-medium text-sm">
            {t("metaBusinessAgent.storeConnection.canRead")}
          </p>
          <ul className="flex flex-col gap-1.5">
            <ReadableItem
              icon="can"
              text={t("metaBusinessAgent.storeConnection.readProducts")}
            />
            <ReadableItem
              icon="can"
              text={t("metaBusinessAgent.storeConnection.readStore")}
            />
          </ul>
        </div>
        <div className="flex flex-col gap-2">
          <p className="font-medium text-sm">
            {t("metaBusinessAgent.storeConnection.cannotSee")}
          </p>
          <ul className="flex flex-col gap-1.5">
            <ReadableItem
              icon="cannot"
              text={t("metaBusinessAgent.storeConnection.cannotSeeItems")}
            />
          </ul>
        </div>
        <p className="text-muted-foreground text-sm">
          {t("metaBusinessAgent.storeConnection.disconnectNote")}
        </p>
        {failure ? (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </ConfirmDialog>
  )
}

/** Disconnecting stops Meta AI's access immediately. */
export function DisconnectStoreDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
}: StoreDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()

  const disconnect = useMutation(
    orpc.metaBusinessAgentAPIs.disconnectStore.mutationOptions({
      onSuccess: async () => {
        await invalidate("storeConnection")
        toast.success(t("messages.savedSuccessfully"))
        onOpenChange(false)
      },
      onError: async (error) => {
        toast.error(errorMessage(error))
        await invalidate("storeConnection")
      },
    }),
  )

  return (
    <ConfirmDialog
      confirmLabel={t("actions.disconnect")}
      description={t("metaBusinessAgent.storeConnection.disconnectDescription")}
      destructive
      isPending={disconnect.isPending}
      onConfirm={() => disconnect.mutate({ workspaceId, inboxId })}
      onOpenChange={onOpenChange}
      open={open}
      title={t("metaBusinessAgent.storeConnection.disconnectTitle")}
    />
  )
}
