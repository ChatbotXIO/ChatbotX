"use client"

import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useFormContext, useWatch } from "react-hook-form"
import { SWITCH_FIELD_CLASS } from "@/features/channel-connect/components/manual-token-connect/manual-token-connect-section"
import { useStartNavigation } from "../hooks/use-start-navigation"
import { FORM_FIELDS } from "../libs/form-fields"
import { navigateWhatsappConnect } from "../libs/navigate-connect"
import type { ConnectWhatsappSchema } from "../schema"
import { ManualConnectSection } from "./whatsapp-connect-sections"

type SdkConnectSectionProps = {
  visibility: { manualConnect: boolean }
  watchManualConnect: boolean
  workspaceId?: string | null
  /** A number has connected and the page is moving on to its next step. */
  isConnected: boolean
}

const LAUNCH_BUTTON_CLASS =
  "inline-flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-md bg-secondary px-4 py-2 font-medium text-secondary-foreground text-sm shadow-xs transition-all hover:bg-secondary/80 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40"

export function SdkConnectSection({
  visibility,
  watchManualConnect,
  workspaceId,
  isConnected,
}: SdkConnectSectionProps) {
  const t = useTranslations()
  const { control } = useFormContext<ConnectWhatsappSchema>()
  const watchConnectExisting = useWatch({
    control,
    name: FORM_FIELDS.CONNECT_EXISTING,
  })

  const { isStarting, start } = useStartNavigation()
  const openFacebookDialog = () => {
    start(() => navigateWhatsappConnect(workspaceId, watchConnectExisting))
  }

  // While leaving for Meta, or once a number has connected, every option is frozen
  // (a disabled fieldset disables each control inside it) so no second signup starts.
  return (
    <fieldset className="space-y-4" disabled={isStarting || isConnected}>
      <SwitchField
        formItemClassName={SWITCH_FIELD_CLASS}
        label={t("whatsapp.connectExisting")}
        name={FORM_FIELDS.CONNECT_EXISTING}
        required
      />

      {visibility.manualConnect && (
        <ManualConnectSection watchManualConnect={watchManualConnect} />
      )}

      <div className="flex items-center justify-end gap-2">
        {!watchManualConnect && (
          <EmbeddedSignupButton
            isConnected={isConnected}
            isStarting={isStarting}
            onLaunch={openFacebookDialog}
          />
        )}
      </div>
    </fieldset>
  )
}

type EmbeddedSignupButtonProps = {
  isStarting: boolean
  isConnected: boolean
  onLaunch: () => void
}

function EmbeddedSignupButton({
  isStarting,
  isConnected,
  onLaunch,
}: EmbeddedSignupButtonProps) {
  const t = useTranslations()
  const isBusy = isStarting || isConnected
  return (
    <Button
      className={LAUNCH_BUTTON_CLASS}
      disabled={isBusy}
      onClick={onLaunch}
      type="button"
    >
      {isBusy && <Loader2Icon className="animate-spin" />}
      {isConnected
        ? t("whatsapp.autoConnect.inProgress")
        : t("actions.continue")}
    </Button>
  )
}
