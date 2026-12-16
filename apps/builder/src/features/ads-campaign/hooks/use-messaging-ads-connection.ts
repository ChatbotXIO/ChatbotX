"use client"

import type { MessagingAdChannel } from "@chatbotx.io/database/partials"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { connectMessagingAdsAction } from "../actions/connect.action"
import { disconnectMessagingAdsAction } from "../actions/disconnect.action"

const toastServerError = ({
  error,
}: {
  error: { serverError?: string }
}): void => {
  if (error.serverError) {
    toast.error(error.serverError)
  }
}

/**
 * Connect (or reconnect) and disconnect of one integration's Click-to-Message
 * Ads connection, for the account list rows and the detail box. A disconnect
 * refreshes the page's server data, then runs `onDisconnected` (e.g. close the
 * confirmation).
 */
export function useMessagingAdsConnection(input: {
  workspaceId: string
  channel: MessagingAdChannel
  integrationId: string
  onDisconnected?: () => void
}) {
  const { workspaceId, channel, integrationId, onDisconnected } = input
  const router = useRouter()
  const queryClient = useQueryClient()
  const { executeAsync: connect, isPending: isConnecting } = useAction(
    connectMessagingAdsAction.bind(null, workspaceId, integrationId),
    { onError: toastServerError },
  )
  const { executeAsync: disconnect, isPending: isDisconnecting } = useAction(
    disconnectMessagingAdsAction.bind(null, workspaceId, integrationId),
    {
      onSuccess: () => {
        onDisconnected?.()
        // Reports and ad account lists read through this connection too.
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        router.refresh()
      },
      onError: toastServerError,
    },
  )
  return {
    connect: () => connect({ channel }),
    isConnecting,
    disconnect: () => disconnect({ channel }),
    isDisconnecting,
  }
}
