import type { SocialProvider } from "@chatbotx.io/database/partials"
import {
  SOCIAL_PROVIDER_INBOX_CHANNEL,
  socialProviders,
} from "@chatbotx.io/utils/social-account"
import { resolveChannelCreatable } from "@/lib/workspace/resolve-channel-creatable"

/** The networks whose channel the tenant's channel-visibility policy still lets this workspace create (an already-connected inbox stays visible either way). */
export const creatableInboxNetworks = async (
  workspaceId: string,
): Promise<SocialProvider[]> => {
  const entries = await Promise.all(
    socialProviders.options.map(async (provider) => ({
      creatable: await resolveChannelCreatable(
        workspaceId,
        SOCIAL_PROVIDER_INBOX_CHANNEL[provider],
      ),
      provider,
    })),
  )
  return entries
    .filter((entry) => entry.creatable)
    .map((entry) => entry.provider)
}
