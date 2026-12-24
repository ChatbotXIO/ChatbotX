import { type ChannelType, channelTypes } from "@chatbotx.io/database/partials"
import {
  CHANNEL_CAPABILITIES,
  type ChannelCapability,
} from "@chatbotx.io/utils/channel"

/** The receipts a channel reports back after a send, the same ones `CHANNEL_CAPABILITIES` declares. */
export type ReceiptKind = keyof ChannelCapability["messageReceipts"]

/** The channels of `inboxChannels` (workspace inboxes in scope) that report `kind`, each once. */
export const channelsReporting = (
  kind: ReceiptKind,
  inboxChannels: readonly string[],
): ChannelType[] => {
  const present = new Set(inboxChannels)
  return channelTypes.options.filter(
    (channel) =>
      present.has(channel) &&
      CHANNEL_CAPABILITIES[channel].messageReceipts[kind],
  )
}
