import type { MessagingAdChannel } from "@chatbotx.io/database/partials"

export type MessagingAdsIntegrationRef = {
  workspaceId: string
  channel: MessagingAdChannel
  integrationId: string
}

// Includes workspaceId: the shared Redis cache must never serve one workspace's
// Graph reads to another workspace that reuses the same channel + integration
// id, so the key itself is the tenancy boundary.
export const messagingAdsScope = (ref: MessagingAdsIntegrationRef): string =>
  `${ref.workspaceId}:${ref.channel}:${ref.integrationId}`
