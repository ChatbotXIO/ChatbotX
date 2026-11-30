import { toChannelType } from "@chatbotx.io/connections"
import type {
  ChannelType,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import { isSessionOAuthProvider } from "./assert-link-provider"

/** Candidate OAuth providers a link can be issued for, in display order. */
const LINK_CANDIDATES: IntegrationType[] = [
  "instagram",
  "instagramFacebook",
  "tiktok",
  "messenger",
  "threads",
  "zalo",
]

/** The providers worth offering in Settings: session OAuth and visible to the tenant. */
export const connectLinkProviders = (
  visibleChannels: readonly ChannelType[],
): IntegrationType[] =>
  LINK_CANDIDATES.filter(
    (provider) =>
      isSessionOAuthProvider(provider) &&
      visibleChannels.includes(toChannelType(provider)),
  )
