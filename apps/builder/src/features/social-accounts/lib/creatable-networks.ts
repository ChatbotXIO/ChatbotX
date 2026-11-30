import type { SocialProvider } from "@chatbotx.io/database/partials"
import { resolveChannelCreatable } from "@/lib/workspace/resolve-channel-creatable"
import { CONNECT_NETWORKS, NETWORK_CHANNELS } from "./connections"

/** The networks whose channel the tenant's channel-visibility policy still lets this workspace create (an already-connected inbox stays visible either way). */
export const creatableInboxNetworks = async (
  workspaceId: string,
): Promise<SocialProvider[]> => {
  const entries = await Promise.all(
    CONNECT_NETWORKS.map(async (provider) => ({
      creatable: await resolveChannelCreatable(
        workspaceId,
        NETWORK_CHANNELS[provider],
      ),
      provider,
    })),
  )
  return entries
    .filter((entry) => entry.creatable)
    .map((entry) => entry.provider)
}
