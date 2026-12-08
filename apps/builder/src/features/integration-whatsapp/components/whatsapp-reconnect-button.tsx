"use client"

import type { WhatsappCredentialPublic } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useStartNavigation } from "../hooks/use-start-navigation"
import { navigateWhatsappIntegration } from "../libs/navigate-connect"

export function WhatsappReconnectButton({
  integrationWhatsappId,
  settings,
  workspaceId,
  disabled = false,
}: {
  integrationWhatsappId: string
  settings: WhatsappCredentialPublic | null
  workspaceId: string
  disabled?: boolean
}) {
  const t = useTranslations()
  const { isStarting, start } = useStartNavigation()
  return (
    <Button
      disabled={disabled || isStarting}
      onClick={() => {
        if (!settings?.clientId) {
          toast.error(t("messages.needToAddSettings"))
          return
        }
        start(() =>
          navigateWhatsappIntegration(
            "reconnect",
            workspaceId,
            integrationWhatsappId,
          ),
        )
      }}
      size="sm"
      variant="outline"
    >
      {isStarting && <Loader2Icon className="animate-spin" />}
      {t("ads.connectAccounts.reconnect")}
    </Button>
  )
}
