import {
  type ChannelHealth,
  type ChannelHealthRequest,
  channelHealthService,
} from "@chatbotx.io/business"
import { createChannelHealthReader } from "@chatbotx.io/channel-registry/channel-health"
import { getBrokerOrigin } from "@/lib/oauth-broker"

// Webhooks are registered on the broker origin (`buildBrokerCallbackUrl`),
// so that is the origin a healthy webhook must point at.
const readChannelHealth = createChannelHealthReader({
  callbackOrigin: getBrokerOrigin(),
})

/** The inbox's channel health (cached 10 minutes). Shared by the UI and the public API. */
export async function getInboxChannelHealth(
  input: ChannelHealthRequest,
): Promise<ChannelHealth> {
  return await channelHealthService.get({ ...input, read: readChannelHealth })
}

/** Re-reads the channel now and stores its current account name. Never refreshes the token. */
export async function refreshInboxChannelInfo(
  input: ChannelHealthRequest,
): Promise<ChannelHealth> {
  return await channelHealthService.refreshInfo({
    ...input,
    read: readChannelHealth,
  })
}
