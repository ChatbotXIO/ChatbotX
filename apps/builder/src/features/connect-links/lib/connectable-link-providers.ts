import "server-only"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import { hasOAuthCredential } from "@/features/connections/lib/resolve-connect-credential"
import { resolveChannelPolicy } from "@/lib/workspace/resolve-visible-channels"
import { connectLinkProviders } from "./link-providers"

/** Channels this workspace is offered for links, split by whether a link can connect them yet. */
export type LinkProviderCandidates = {
  /** Session OAuth, visible to the tenant and with a platform credential configured. */
  connectable: IntegrationType[]
  /** Offered to the tenant but with no platform credential: set the channel up first. */
  notSetUp: IntegrationType[]
}

/**
 * The channels a link can really connect for this workspace (`connectable`):
 * session OAuth and visible to its tenant (`connectLinkProviders`), and with a
 * platform credential configured for the workspace's owner. These are the same
 * checks `assertConnectLinkProvider` makes per link, resolved once per request
 * for the whole candidate list (one policy read plus one cached,
 * non-decrypting credential lookup per candidate, no per-link queries). The
 * visible ones that only lack a credential are `notSetUp`, so Settings can show
 * them disabled with the reason. An infrastructure failure is thrown (a 5xx),
 * never read as "not configured".
 */
export const resolveLinkProviderCandidates = async (
  workspaceId: string,
): Promise<LinkProviderCandidates> => {
  const policy = await resolveChannelPolicy(workspaceId)
  if (!policy) {
    return { connectable: [], notSetUp: [] }
  }
  const candidates = connectLinkProviders(policy.visibleChannels)
  const configured = await Promise.all(
    candidates.map((provider) =>
      hasOAuthCredential({ provider, ownerId: policy.ownerId }),
    ),
  )
  return {
    connectable: candidates.filter((_provider, index) => configured[index]),
    notSetUp: candidates.filter((_provider, index) => !configured[index]),
  }
}

export const resolveConnectableLinkProviders = async (
  workspaceId: string,
): Promise<IntegrationType[]> =>
  (await resolveLinkProviderCandidates(workspaceId)).connectable
