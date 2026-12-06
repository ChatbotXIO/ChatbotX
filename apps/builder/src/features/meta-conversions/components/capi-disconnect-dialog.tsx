"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon, UnplugIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"
import type { disconnectMessengerCapiAction } from "@/features/integration-messenger/actions/disconnect-capi.action"

type CapiDisconnectDialogProps = {
  workspaceId: string
  integrationId: string
  /** What the dialog title names, e.g. "Messenger Page · Shop A". */
  featureLabel: string
  // Messenger/Instagram/WhatsApp disconnect actions share one signature; the
  // Messenger action type stands in as the shared contract for every channel.
  disconnectAction: typeof disconnectMessengerCapiAction
  /** Runs after a successful disconnect, for callers that read the state through a query. */
  onDisconnected?: () => void
  disabled?: boolean
  /**
   * Opened from somewhere else (a row's "⋯" menu): the caller owns the open state
   * and no button is rendered here.
   */
  controlled?: { open: boolean; onOpenChange: (open: boolean) => void }
  /** `quiet`: red text without a filled button, for a row that has a main action beside it. */
  appearance?: keyof typeof triggerAppearance
}

const triggerAppearance = {
  solid: { variant: "destructive", className: undefined },
  quiet: {
    variant: "ghost",
    className:
      "text-destructive hover:bg-destructive/10 hover:text-destructive",
  },
} as const

/**
 * Disconnect for a Meta destination: always asks first, and says what is kept
 * (history, Auto send rules, the dataset) because only the sending stops.
 */
export function CapiDisconnectDialog({
  workspaceId,
  integrationId,
  featureLabel,
  disconnectAction,
  onDisconnected,
  disabled = false,
  controlled,
  appearance = "solid",
}: CapiDisconnectDialogProps) {
  const t = useTranslations()
  const router = useRouter()
  const [ownOpen, setOwnOpen] = useState(false)
  const open = controlled?.open ?? ownOpen
  const setOpen = controlled?.onOpenChange ?? setOwnOpen
  const disconnect = useAction(
    disconnectAction.bind(null, workspaceId, integrationId),
    {
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("metaConversions.errors.saveFailed"))
      },
      onSuccess: () => {
        setOpen(false)
        router.refresh()
        onDisconnected?.()
      },
    },
  )

  return (
    <DisconnectIntegrationDialog
      description={t("conversions.disconnect.description")}
      featureLabel={featureLabel}
      isPending={disconnect.isPending}
      onConfirm={() => disconnect.execute()}
      onOpenChange={setOpen}
      open={open}
      showTrigger={controlled === undefined}
      trigger={
        <Button
          className={triggerAppearance[appearance].className}
          disabled={disabled || disconnect.isPending}
          type="button"
          variant={triggerAppearance[appearance].variant}
        >
          {disconnect.isPending ? (
            <Loader2Icon className="animate-spin" />
          ) : (
            <UnplugIcon />
          )}
          {t("metaConversions.disconnect")}
        </Button>
      }
    />
  )
}
