import type { TrackingLinkChannel } from "@chatbotx.io/business/ads-tracking-link/schema"
import { adsTrackingLinkNetworks } from "@chatbotx.io/database/partials"
import { NETWORK_LABELS } from "./ads-time-report"

/** An inbox a link can open. */
export interface AdsTrackingLinkInboxOption {
  channel: TrackingLinkChannel
  id: string
  name: string
}

/** Brand names, as in the report. */
export const NETWORK_OPTIONS = adsTrackingLinkNetworks.options.map(
  (network) => ({ value: network, label: NETWORK_LABELS[network] }),
)

export const CHANNEL_LABEL_KEY = {
  messenger: "fields.messenger.label",
  instagram: "fields.instagram.label",
  whatsapp: "fields.whatsapp.label",
  telegram: "fields.telegram.label",
  line: "fields.line.label",
  zalo: "fields.zalo.label",
} as const satisfies Record<TrackingLinkChannel, string>
