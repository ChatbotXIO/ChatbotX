import type { MetaConversionsChannel } from "@chatbotx.io/business"
import { connectInstagramCapiAction } from "@/features/integration-instagram/actions/connect-capi.action"
import { disconnectInstagramCapiAction } from "@/features/integration-instagram/actions/disconnect-capi.action"
import { connectMessengerCapiAction } from "@/features/integration-messenger/actions/connect-capi.action"
import { disconnectMessengerCapiAction } from "@/features/integration-messenger/actions/disconnect-capi.action"
import { disconnectWhatsappCapiAction } from "@/features/integration-whatsapp/actions/disconnect-capi.action"
import type { CapiOAuthChannel } from "@/features/meta-conversions/lib/capi-connect-result"

// The three channels' actions share one signature each; the Messenger action
// type stands in as the contract (as the integration tabs already do).

/** Messenger and Instagram connect through a Facebook redirect action; WhatsApp through its own start route. */
export const oauthConnectActions = {
  messenger: connectMessengerCapiAction,
  instagram: connectInstagramCapiAction,
} as const satisfies Record<CapiOAuthChannel, typeof connectMessengerCapiAction>

export const disconnectActions = {
  messenger: disconnectMessengerCapiAction,
  instagram: disconnectInstagramCapiAction,
  whatsapp: disconnectWhatsappCapiAction,
} as const satisfies Record<
  MetaConversionsChannel,
  typeof disconnectMessengerCapiAction
>
