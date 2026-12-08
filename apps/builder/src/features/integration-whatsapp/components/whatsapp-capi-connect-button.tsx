"use client"

import type { WhatsappCredentialPublic } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useStartNavigation } from "../hooks/use-start-navigation"
import { navigateWhatsappIntegration } from "../libs/navigate-connect"

type WhatsappCapiConnectButtonProps = {
  integrationWhatsappId: string
  workspaceId: string
  settings: WhatsappCredentialPublic | null
  disabled?: boolean
  label?: string
  /** The query of the page to return to, read when the connect starts. */
  returnQuery?: () => string
}

export function WhatsappCapiConnectButton({
  integrationWhatsappId,
  workspaceId,
  settings,
  disabled = false,
  label,
  returnQuery,
}: WhatsappCapiConnectButtonProps) {
  const t = useTranslations()
  const { isStarting, start } = useStartNavigation()
  const connect = () => {
    if (!settings?.clientId) {
      toast.error(t("messages.needToAddSettings"))
      return
    }
    if (!settings.capiConfigId) {
      toast.error(t("metaConversions.errors.capiNotConfigured"))
      return
    }
    start(() =>
      navigateWhatsappIntegration(
        "capi",
        workspaceId,
        integrationWhatsappId,
        returnQuery?.(),
      ),
    )
  }
  return (
    <Button disabled={disabled || isStarting} onClick={connect} type="button">
      {isStarting && <Loader2Icon className="animate-spin" />}
      {label ?? t("metaConversions.connect.button")}
    </Button>
  )
}
