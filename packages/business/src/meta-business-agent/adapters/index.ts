import type { MetaBusinessAgentChannel } from "@chatbotx.io/utils/channel"
import type { MetaBusinessAgentAdapter } from "./types"
import { whatsappMetaBusinessAgentAdapter } from "./whatsapp"

/** One adapter per channel in `META_BUSINESS_AGENT_CHANNEL_POLICIES`. */
export const META_BUSINESS_AGENT_ADAPTERS = {
  whatsapp: whatsappMetaBusinessAgentAdapter,
} as const satisfies {
  [TChannel in MetaBusinessAgentChannel]: MetaBusinessAgentAdapter<TChannel>
}
