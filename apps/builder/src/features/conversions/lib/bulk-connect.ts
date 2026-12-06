import type { ConversionDestinationItem } from "@chatbotx.io/business"
import {
  BULK_CONNECT_MAX_INTEGRATIONS,
  CAPI_OAUTH_CHANNELS,
  type CapiOAuthChannel,
} from "@/features/meta-conversions/lib/capi-connect-result"

type BulkCandidate = Pick<
  ConversionDestinationItem,
  "channel" | "destinationKey" | "integrationId" | "setup"
>

type BulkSelectionItem = {
  destinationKey: string
  integrationId: string
}

/** The chosen destinations; all of one channel, because one Facebook confirmation serves one channel. */
export type BulkSelection = {
  channel: CapiOAuthChannel
  items: BulkSelectionItem[]
}

export const bulkConnectLabelKey = {
  messenger: "conversions.bulk.connectMessenger",
  instagram: "conversions.bulk.connectInstagram",
} as const satisfies Record<CapiOAuthChannel, string>

/**
 * The channel a destination can be bulk-connected on, or `null`. Only unconnected
 * Messenger Pages and Instagram accounts qualify: WhatsApp is connected one number
 * at a time, and an Instagram Business Login account is never "not connected" (it
 * has no Conversions API, so it is classified unavailable).
 */
export function bulkChannelOf(
  item: Pick<BulkCandidate, "channel" | "setup">,
): CapiOAuthChannel | null {
  if (item.setup.classification !== "notConnected") {
    return null
  }
  return CAPI_OAUTH_CHANNELS.find((channel) => channel === item.channel) ?? null
}

export type BulkToggleResult = {
  selection: BulkSelection | null
  /** The click began a new group because another channel was already selected. */
  startedNewGroup: boolean
}

/**
 * Ticks or unticks one destination. Ticking one of another channel starts a
 * separate group (the earlier group is dropped, so the admin never sends a mixed
 * batch); the group never exceeds what one confirmation may connect.
 */
export function toggleBulkSelection(
  current: BulkSelection | null,
  item: BulkCandidate,
): BulkToggleResult {
  const channel = bulkChannelOf(item)
  if (!channel) {
    return { selection: current, startedNewGroup: false }
  }
  const picked: BulkSelectionItem = {
    destinationKey: item.destinationKey,
    integrationId: item.integrationId,
  }
  if (!current || current.channel !== channel) {
    return {
      selection: { channel, items: [picked] },
      startedNewGroup: current !== null,
    }
  }
  if (
    current.items.some(
      (entry) => entry.destinationKey === picked.destinationKey,
    )
  ) {
    const items = current.items.filter(
      (entry) => entry.destinationKey !== picked.destinationKey,
    )
    return {
      selection: items.length > 0 ? { channel, items } : null,
      startedNewGroup: false,
    }
  }
  if (current.items.length >= BULK_CONNECT_MAX_INTEGRATIONS) {
    return { selection: current, startedNewGroup: false }
  }
  return {
    selection: { channel, items: [...current.items, picked] },
    startedNewGroup: false,
  }
}

export const isBulkSelected = (
  selection: BulkSelection | null,
  destinationKey: string,
): boolean =>
  selection?.items.some((entry) => entry.destinationKey === destinationKey) ??
  false

/** What the server action takes: the channel travels with every id so the server can refuse a mixed batch itself. */
export const bulkSelectionsOf = (selection: BulkSelection) =>
  selection.items.map(({ integrationId }) => ({
    channel: selection.channel,
    integrationId,
  }))
