"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import type { WhatsappCredentialPublic } from "@chatbotx.io/database/partials"
import { WhatsappCapiConnectButton } from "@/features/integration-whatsapp/components/whatsapp-capi-connect-button"
import { CapiConnectButton } from "@/features/meta-conversions/components/capi-connect-button"
import { useWorkspaceId } from "@/hooks/routing"
import { oauthConnectActions } from "../lib/capi-channel-actions"

/** What the WhatsApp Embedded Signup popup needs; computed on the server, nothing secret. */
export type WhatsappConnectData = {
  settings: WhatsappCredentialPublic | null
  oauthCallbackUrl: string
  coexistIntegrationIds: string[]
}

type DestinationConnectButtonProps = {
  destination: Pick<ConversionDestinationItem, "channel" | "integrationId">
  whatsapp: WhatsappConnectData
  isReconnect?: boolean
  /** Replaces the button's text: "Connect" in the wizard, "Retry" after a failed bulk connect. */
  label?: string
  disabled?: boolean
  /**
   * Reload what a connect attempt changed (WhatsApp stays on the page; OAuth
   * channels reload on return). It runs for a failed attempt too: the server
   * records that (`capiLastConnectFailed*`), so the screen must show it.
   */
  onChanged: () => void
}

/**
 * The channel's own Connect button, moved here from the integration tab:
 * a Facebook redirect for Messenger and Instagram, the Embedded Signup popup
 * for WhatsApp. Google Ads has none (read-only).
 */
export function DestinationConnectButton({
  destination,
  whatsapp,
  isReconnect = false,
  label,
  disabled = false,
  onChanged,
}: DestinationConnectButtonProps) {
  const workspaceId = useWorkspaceId()
  const { channel, integrationId } = destination

  if (channel === "whatsapp") {
    return (
      <WhatsappCapiConnectButton
        disabled={disabled}
        integrationWhatsappId={integrationId}
        isCoexist={whatsapp.coexistIntegrationIds.includes(integrationId)}
        label={label}
        oauthCallbackUrl={whatsapp.oauthCallbackUrl}
        onConnected={onChanged}
        onFailed={onChanged}
        settings={whatsapp.settings}
        workspaceId={workspaceId}
      />
    )
  }
  if (channel === null) {
    return null
  }
  return (
    <CapiConnectButton
      connectAction={oauthConnectActions[channel]}
      disabled={disabled}
      integrationId={integrationId}
      isReconnect={isReconnect}
      label={label}
      workspaceId={workspaceId}
    />
  )
}
