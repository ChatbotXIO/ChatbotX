import type { SocialProvider } from "@chatbotx.io/database/partials"
import {
  isPostManagementChannel,
  type PostManagementChannel,
} from "@chatbotx.io/utils/channel"
import { channelLabel } from "@/features/inboxes/lib/channel-label"
import { PROVIDER_LABELS } from "@/features/social-accounts/lib/connections"

/** The publishing network of each post channel (a Messenger inbox publishes to its Facebook Page). */
export const PROVIDER_BY_POST_CHANNEL: Record<
  PostManagementChannel,
  SocialProvider
> = {
  instagram: "instagram",
  messenger: "facebook",
  threads: "threads",
  tiktok: "tiktok",
}

/** The network of a post's channel, or `undefined` for a channel without a post list. */
export const providerOfPostChannel = (
  channel: string,
): SocialProvider | undefined =>
  isPostManagementChannel(channel)
    ? PROVIDER_BY_POST_CHANNEL[channel]
    : undefined

/**
 * What a post's channel is called: the network people see the post on
 * ("Facebook", not the "Messenger" inbox that publishes it). A channel that
 * publishes no posts keeps its own name.
 */
export const postChannelLabel = (channel: string): string =>
  isPostManagementChannel(channel)
    ? PROVIDER_LABELS[PROVIDER_BY_POST_CHANNEL[channel]]
    : channelLabel(channel)
