"use client"

import { OwnAppWebhookForApp } from "@/features/channel-connect/components/manual-token-connect/own-app-webhook"
import { CONNECT_CHANNEL_REGISTRY } from "@/features/channel-connect/lib/registry"

/** A Page's own-app webhook values to copy again (owner only, own app only). */
export function MessengerOwnAppWebhook({
  workspaceId,
  appId,
}: {
  workspaceId: string
  appId: string
}) {
  return (
    <OwnAppWebhookForApp
      appId={appId}
      config={CONNECT_CHANNEL_REGISTRY.messenger.manualTokenConnect}
      workspaceId={workspaceId}
    />
  )
}
