import type {
  ChannelPostConnectionState,
  SocialProvider,
} from "@chatbotx.io/database/partials"
import type { PostManagementChannel } from "@chatbotx.io/utils/channel"
import type { PublishDestinationState } from "@chatbotx.io/utils/publish-destination"
import type { z } from "zod"
import type { listChannelPostConnectionsResponse } from "@/features/channel-posts/schema/management"
import type {
  listPublishDestinationsResponse,
  publishDestinationResource,
} from "@/features/publish-destinations/schema"

export type PublishDestination = z.infer<typeof publishDestinationResource>

type PublishDestinationGroups = z.infer<typeof listPublishDestinationsResponse>

/** Networks that publish through a connected inbox (TikTok has its own login). */
export type InboxProvider = Exclude<SocialProvider, "tiktok">

/** A state a connected inbox can be shown in (disconnected inboxes are not listed). */
export type VisibleDestinationState = Exclude<
  PublishDestinationState,
  "inboxDisconnected"
>

/** The networks the Connect tab lists, in the order it lists them. */
export const CONNECT_NETWORKS: readonly SocialProvider[] = [
  "facebook",
  "instagram",
  "threads",
  "tiktok",
]

/** The post channel (an inbox's channel) behind each network. */
export const NETWORK_CHANNELS: Record<SocialProvider, PostManagementChannel> = {
  facebook: "messenger",
  instagram: "instagram",
  threads: "threads",
  tiktok: "tiktok",
}

type ConnectionGroups = z.infer<typeof listChannelPostConnectionsResponse>

/** An inbox of a network and whether it can be used, from `channelPostManagement.listConnections`. */
export type ConnectionInbox = {
  id: string
  name: string
  state: ChannelPostConnectionState
}

export type InboxNetworkGroup = {
  /** Inboxes with no publish destination row (TikTok's, or one that is off); each shows its state. */
  connections: ConnectionInbox[]
  destinations: VisibleDestination[]
  provider: SocialProvider
  truncated: boolean
}

export type VisibleDestination = PublishDestination & {
  /** The inbox's post sync was refused for its authorization, though it still publishes. */
  needsReauthorization?: boolean
  state: VisibleDestinationState
}

/** How a network is connected from the Connect tab: an existing flow, never a new one. */
export type InboxConnectFlow =
  | { kind: "href"; channelParam: string }
  | { kind: "instagramDialog" }

export const INBOX_CONNECT_FLOWS: Record<SocialProvider, InboxConnectFlow> = {
  facebook: { channelParam: "messenger", kind: "href" },
  instagram: { kind: "instagramDialog" },
  threads: { channelParam: "threads", kind: "href" },
  tiktok: { channelParam: "tiktok", kind: "href" },
}

/** The channel create page of a `href` flow: the same address the channel settings use to add one. */
export const inboxConnectHref = (
  flow: Extract<InboxConnectFlow, { kind: "href" }>,
  workspaceId: string,
): string =>
  `/channels/create?channel=${flow.channelParam}&workspaceId=${workspaceId}`

export const isInboxProvider = (
  provider: SocialProvider,
): provider is InboxProvider => provider !== "tiktok"

const isVisible = (
  destination: PublishDestination,
): destination is VisibleDestination =>
  destination.state !== "inboxDisconnected"

/**
 * The networks the Connect tab lists: all four, an empty one too, so each can
 * offer Connect. A network shows its connected inboxes with a publish state
 * (`destinations`) and any other inbox of the channel with its connection
 * state (`connections`). TikTok has no inbox destinations: its publishing
 * logins live in their own card, so only its inbox appears here.
 */
export const toInboxNetworkGroups = (
  groups: PublishDestinationGroups["items"],
  connections: ConnectionGroups["items"] = [],
): InboxNetworkGroup[] =>
  CONNECT_NETWORKS.map((provider) => {
    const group = groups.find((candidate) => candidate.provider === provider)
    const inboxes =
      connections.find((entry) => entry.channel === NETWORK_CHANNELS[provider])
        ?.inboxes ?? []
    const needsReauthorization = new Set(
      inboxes
        .filter((inbox) => inbox.state === "needsReauthorization")
        .map((inbox) => inbox.id),
    )
    const destinations = isInboxProvider(provider)
      ? (group?.destinations.filter(isVisible) ?? []).map((destination) => ({
          ...destination,
          needsReauthorization: needsReauthorization.has(
            destination.inboxId ?? "",
          ),
        }))
      : []
    const shownInboxIds = new Set(
      destinations.map((destination) => destination.inboxId),
    )
    return {
      // An inbox network lists at most the first publish inboxes, so a
      // connected inbox is left to those rows (or to that cut-off); only one
      // that needs attention is added. TikTok has no publish rows: it lists all.
      connections: inboxes.filter(
        (inbox) =>
          !shownInboxIds.has(inbox.id) &&
          (!isInboxProvider(provider) || inbox.state !== "connected"),
      ),
      destinations,
      provider,
      truncated: group?.truncated ?? false,
    }
  })

/**
 * A network with nothing to show and nothing to offer is left out, so a member
 * who cannot connect never sees an empty box. An already-connected inbox always
 * keeps its network visible, even when the tenant has since hidden the channel.
 */
export const isNetworkShown = (
  group: InboxNetworkGroup,
  canConnect: boolean,
): boolean =>
  canConnect || group.destinations.length > 0 || group.connections.length > 0

/** Brand names, not translated. */
export const PROVIDER_LABELS: Record<SocialProvider, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  threads: "Threads",
  tiktok: "TikTok",
}

/** Only a destination that cannot publish offers an action. */
export const needsReconnectAction = (
  state: VisibleDestinationState,
): state is Exclude<VisibleDestinationState, "ready"> => state !== "ready"

/** The login-status badge (tone and label) each connection state reuses. */
export const CONNECTION_STATE_STATUS: Record<
  ChannelPostConnectionState,
  keyof typeof LOGIN_STATUS_TONES
> = {
  connected: "connected",
  disconnected: "disconnected",
  needsReauthorization: "needsReauth",
}

export const LOGIN_STATUS_TONES = {
  connected: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  disconnected: "bg-muted text-muted-foreground",
  needsReauth: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
} as const

/** The small tag under an Instagram name when the inbox came through a Facebook Page. */
export const showsViaFacebookTag = (
  destination: Pick<PublishDestination, "provider" | "viaFacebook">,
): boolean => destination.provider === "instagram" && destination.viaFacebook
