import type { ConnectionStatus } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import type { StatusTone } from "@/features/integration-google-ads/lib/status"

/** Tone and label of a stored connection's state, shared by the Connections page and the Click-to-Message list. */
export const CONNECTION_STATUS_BADGE = {
  connected: { tone: "success", labelKey: "ads.connections.status.connected" },
  reconnectRequired: {
    tone: "danger",
    labelKey: "ads.connections.status.reconnectRequired",
  },
  notConnected: {
    tone: "muted",
    labelKey: "ads.connections.status.notConnected",
  },
} as const satisfies Record<
  ConnectionStatus,
  { tone: StatusTone; labelKey: string }
>
